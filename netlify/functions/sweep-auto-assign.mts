import { createAdminClient } from "../../lib/supabase/admin.ts";
import { mapActivity, mapCustomer, mapCustomerAssignment, mapProfile, mapStage } from "../../lib/mappers.ts";
import { computeAutoSecondAssignPlan, type TeamSwitch } from "../../lib/autoSecondAssign.ts";
import { attachSeats, fetchAllSeatRows } from "../../lib/assignments.ts";
import { attachParttime } from "../../lib/membership.ts";

export const config = { schedule: "@daily" };

export default async () => {
  const supabase = createAdminClient();

  const [
    { data: profileRows, error: profileError },
    { data: teamRows, error: teamError },
    { data: stageRows, error: stageError },
    { data: customerRows, error: customerError },
    { data: activityRows, error: activityError },
  ] = await Promise.all([
    supabase.from("profiles").select("*"),
    supabase.from("teams").select("id, last_auto_assigned_user_id, auto_assign_enabled, auto_assign_resumed_at"),
    supabase.from("pipeline_stages").select("*"),
    supabase.from("customers").select("*").order("name"),
    supabase.from("activities").select("*").order("created_at", { ascending: false }),
  ]);

  if (profileError) throw profileError;
  if (teamError) throw teamError;
  if (stageError) throw stageError;
  if (customerError) throw customerError;
  if (activityError) throw activityError;
  const { rows: seatRows, error: seatError } = await fetchAllSeatRows(supabase);
  if (seatError) throw seatError;

  const { data: parttimeRows, error: parttimeError } = await supabase.from("parttime_teams").select("user_id, team_id");
  if (parttimeError) throw parttimeError;
  const users = attachParttime(
    (profileRows ?? []).map(mapProfile),
    (parttimeRows ?? []).map((r) => ({ userId: r.user_id as string, teamId: r.team_id as string }))
  );

  const teams: TeamSwitch[] = (teamRows ?? []).map((t) => ({
    id: t.id as string,
    lastAutoAssignedUserId: (t.last_auto_assigned_user_id ?? null) as string | null,
    autoAssignEnabled: (t.auto_assign_enabled ?? true) as boolean,
    autoAssignResumedAt: (t.auto_assign_resumed_at ?? "1970-01-01T00:00:00Z") as string,
  }));

  const stages = (stageRows ?? []).map(mapStage);
  const customers = attachSeats((customerRows ?? []).map(mapCustomer), seatRows.map((r) => mapCustomerAssignment(r as Parameters<typeof mapCustomerAssignment>[0])));

  const usersById = new Map(users.map((u) => [u.id, u]));
  const activities = (activityRows ?? []).map((row) => mapActivity(row, usersById));

  const actions = computeAutoSecondAssignPlan(customers, users, stages, activities, Date.now(), teams);

  for (const action of actions) {
    const { error: seatInsertError } = await supabase.from("customer_assignments").insert({
      customer_id: action.customerId,
      team_id: action.teamId,
      slot: 2,
      user_id: action.winnerId,
      pool: "ACTIVE",
      stage_id: action.stageId,
    });
    if (seatInsertError) {
      console.error(`sweep-auto-assign: failed to assign customer ${action.customerId}:`, seatInsertError);
      continue;
    }

    const { error: teamUpdateError } = await supabase
      .from("teams")
      .update({ last_auto_assigned_user_id: action.winnerId })
      .eq("id", action.teamId);
    if (teamUpdateError) {
      console.error(`sweep-auto-assign: failed to update team ${action.teamId} pointer:`, teamUpdateError);
    }

    const { error: eventInsertError } = await supabase
      .from("assignment_events")
      .insert({ customer_id: action.customerId, user_id: action.winnerId, slot: 2 });
    if (eventInsertError) {
      console.error(`sweep-auto-assign: failed to insert assignment_events for customer ${action.customerId}:`, eventInsertError);
    }
  }

  console.log(`sweep-auto-assign: ${actions.length} customer(s) assigned`);
};

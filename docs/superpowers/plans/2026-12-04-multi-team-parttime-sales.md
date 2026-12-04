# Multi-team Part-time Sales Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One account keeps its home team and role, and can also take customers as a salesperson in other teams.

**Architecture:** New table `parttime_teams (user_id, team_id)`. The app attaches the rows to each `User` as `parttimeTeamIds` (same pattern as customer seats), and every "can this person hold a seat for this team" check goes through `inTeam()`. The database adds permissive RLS policies beside the existing ones and replaces only two trigger functions.

**Tech Stack:** Next.js 15, React 18, TypeScript 5.5, Supabase (Postgres + RLS + Realtime), Netlify scheduled function. Tests are `node --experimental-strip-types lib/<name>.check.ts` scripts.

**Spec:** `docs/superpowers/specs/2026-12-04-multi-team-parttime-sales-design.md`

## Global Constraints

- Pickers show the name only. Never append "(Part-time)" or any marker. (The existing ADMIN-only home-team suffix stays.)
- Home team, role, manager powers and `created_by_team_id` for new customers do not change.
- Part-time gives no management power over that team.
- One account holds at most one seat per customer (existing unique constraint).
- Auto Assign switch and Active / Potential pool limits are per account, summed across teams.
- A part-time team cannot be removed while the person holds a seat under it.
- SQL is run by hand in Supabase, BEFORE the app is deployed.
- Out of scope: Dashboard and Agent Logs member lists, Blasting, notifications (the client inserts none).
- Work on a branch `feature/parttime-sales`. Commit only if the user has allowed commits.

---

### Task 1: Membership helpers and auto-assign

**Files:**
- Create: `lib/membership.ts`, `lib/membership.check.ts`
- Modify: `lib/types.ts` (User), `lib/mappers.ts:8`, `lib/autoSecondAssign.ts:124`, `lib/autoSecondAssign.check.ts`, `lib/dashboardMetrics.check.ts:57`

**Interfaces:**
- Produces: `User.parttimeTeamIds: string[]`; `ParttimeTeam { userId: string; teamId: string }`; `inTeam(user, teamId): boolean`; `attachParttime(users, rows): User[]`; `seatTeamFor(assignee, actor, preferredTeamId): string | null`

- [ ] **Step 1: Write the failing test** — `lib/membership.check.ts`

```ts
// Self-check. Run with: node --experimental-strip-types lib/membership.check.ts
import assert from "node:assert";
import { attachParttime, inTeam, seatTeamFor } from "./membership.ts";

const sueki = { id: "s", teamId: "su", parttimeTeamIds: ["sk"] };

assert.strictEqual(inTeam(sueki, "su"), true);
assert.strictEqual(inTeam(sueki, "sk"), true);
assert.strictEqual(inTeam(sueki, "x"), false);
assert.strictEqual(inTeam({ teamId: null }, null), false);

// manager: the seat goes to the manager's own team
assert.strictEqual(seatTeamFor(sueki, { role: "MANAGER", teamId: "sk" }, "su"), "sk");
// admin: the preferred team (the customer's creating team) when the person belongs to it
assert.strictEqual(seatTeamFor(sueki, { role: "ADMIN", teamId: null }, "sk"), "sk");
// otherwise the home team
assert.strictEqual(seatTeamFor(sueki, { role: "ADMIN", teamId: null }, "x"), "su");
assert.strictEqual(seatTeamFor(sueki, { role: "ADMIN", teamId: null }, null), "su");

const attached = attachParttime(
  [{ id: "s", parttimeTeamIds: [] as string[] }, { id: "t", parttimeTeamIds: [] as string[] }],
  [{ userId: "s", teamId: "sk" }, { userId: "s", teamId: "x" }]
);
assert.deepStrictEqual(attached.map((u) => u.parttimeTeamIds), [["sk", "x"], []]);

console.log("membership: all checks passed");
```

And append to `lib/autoSecondAssign.check.ts` (before its final log line):

```ts
// part-time sales rotate in their extra team
{
  const c = customer({ id: "pt-1", assignedToUserId: "owner-pt", createdBy: "x", createdByTeamId: "team-pt", createdAt: isoDaysAgo(10) });
  const teams = [{ id: "team-pt", lastAutoAssignedUserId: null, autoAssignEnabled: true, autoAssignResumedAt: "1970-01-01T00:00:00Z" }];
  const pt = user({ id: "pt", name: "Part", role: "MANAGER", teamId: "elsewhere", parttimeTeamIds: ["team-pt"] });
  const plan = (u: User, cs = [c]) => computeAutoSecondAssignPlan(cs, [u], [stage({ id: "s", isDefault: true })], [], NOW, teams);
  assert.strictEqual(plan(pt)[0]?.winnerId, "pt");
  assert.strictEqual(plan(pt)[0]?.teamId, "team-pt");
  assert.strictEqual(plan({ ...pt, autoAssignEnabled: false }).length, 0);
  assert.strictEqual(plan({ ...pt, activePoolLimit: 0 }).length, 0);
  assert.strictEqual(plan({ ...pt, id: "owner-pt" }).length, 0); // already holds a seat
}
```

- [ ] **Step 2: Run, expect FAIL**

```powershell
node --experimental-strip-types lib/membership.check.ts
```
Expected: `Cannot find module ... membership.ts`

- [ ] **Step 3: Implement**

`lib/types.ts` — add to `User` after `teamId`, and add the row type below it:

```ts
  parttimeTeamIds: string[];
```
```ts
export interface ParttimeTeam {
  userId: string;
  teamId: string;
}
```

`lib/membership.ts`:

```ts
import type { ParttimeTeam, Role } from "./types.ts";

/** Home team or one of the part-time teams. */
export function inTeam(user: { teamId: string | null; parttimeTeamIds?: string[] }, teamId: string | null | undefined): boolean {
  return !!teamId && (user.teamId === teamId || !!user.parttimeTeamIds?.includes(teamId));
}

export function attachParttime<T extends { id: string; parttimeTeamIds: string[] }>(users: T[], rows: ParttimeTeam[]): T[] {
  return users.map((u) => ({ ...u, parttimeTeamIds: rows.filter((r) => r.userId === u.id).map((r) => r.teamId) }));
}

/** Which team's seat a person takes when `actor` assigns them. */
export function seatTeamFor(
  assignee: { teamId: string | null; parttimeTeamIds?: string[] },
  actor: { role: Role; teamId: string | null },
  preferredTeamId: string | null
): string | null {
  const wanted = actor.role === "MANAGER" ? actor.teamId : preferredTeamId;
  return inTeam(assignee, wanted) ? wanted : assignee.teamId;
}
```

`lib/mappers.ts` `mapProfile`: add `parttimeTeamIds: [],` after `teamId: row.team_id,`.

Add `parttimeTeamIds: [],` to the `user()` defaults in `lib/autoSecondAssign.check.ts:36` and `lib/dashboardMetrics.check.ts:57`.

`lib/autoSecondAssign.ts`: import `{ inTeam } from "./membership.ts"` and in the candidate filter replace `u.teamId === teamId` with `inTeam(u, teamId)`.

- [ ] **Step 4: Run, expect PASS**

```powershell
node --experimental-strip-types lib/membership.check.ts
```
```powershell
node --experimental-strip-types lib/autoSecondAssign.check.ts
```
```powershell
npx tsc --noEmit
```
If tsc reports another `User` literal missing `parttimeTeamIds`, add `parttimeTeamIds: []` there.

- [ ] **Step 5: Commit** — `git commit -m "Part-time sales: membership helpers and auto-assign candidates"`

---

### Task 2: SQL migration

**Files:** Modify `supabase/schema.sql` (append a commented block, the repo's convention)

**Interfaces:** Produces table `parttime_teams(user_id uuid, team_id uuid)`.

- [ ] **Step 1: Read the live database first.** The user runs this and sends the output; `schema.sql` is not proof of production.

```sql
select tablename, policyname, cmd, qual, with_check from pg_policies
where tablename in ('profiles','customer_assignments','activities','removal_requests','assignment_events','stage_events')
order by 1, 2;
select proname, prosrc from pg_proc where proname in ('protect_seat_row','trg_profiles_move_seats');
```
If either function body differs from the Phase 3c block, stop and merge the difference into Step 2.

- [ ] **Step 2: Append the migration** (uncommented when handed to the user)

```sql
begin;

create table parttime_teams (
  user_id uuid not null references profiles (id) on delete cascade,
  team_id uuid not null references teams (id) on delete cascade,
  primary key (user_id, team_id)
);
alter table parttime_teams enable row level security;
create policy "parttime_teams_select" on parttime_teams for select using (auth.uid() is not null);
create policy "parttime_teams_insert_admin" on parttime_teams for insert with check (is_admin());
create policy "parttime_teams_delete_admin" on parttime_teams for delete using (is_admin());
alter publication supabase_realtime add table parttime_teams;

-- cannot remove a part-time team while a seat is held under it
create or replace function trg_parttime_guard() returns trigger as $$
begin
  -- a cascade from deleting the person or the team, or the team became their home: allow
  if not exists (select 1 from profiles where id = old.user_id and team_id is distinct from old.team_id)
     or not exists (select 1 from teams where id = old.team_id) then
    return old;
  end if;
  if exists (select 1 from customer_assignments where user_id = old.user_id and team_id = old.team_id) then
    raise exception 'this person still holds customers in that team; reassign them first';
  end if;
  return old;
end;
$$ language plpgsql security definer set search_path = public;
create trigger parttime_teams_guard before delete on parttime_teams
  for each row execute function trg_parttime_guard();

-- a seat's occupant may belong to the seat's team as home or part-time
create or replace function protect_seat_row() returns trigger as $$
begin
  if pg_trigger_depth() > 1 then
    return new;
  end if;
  if tg_op = 'UPDATE' and (
    new.customer_id is distinct from old.customer_id
    or new.team_id is distinct from old.team_id
    or new.slot is distinct from old.slot
  ) then
    raise exception 'a seat cannot be moved to another customer, team or seat number';
  end if;
  if tg_op = 'INSERT' or new.user_id is distinct from old.user_id then
    if not exists (select 1 from profiles where id = new.user_id and team_id = new.team_id)
       and not exists (select 1 from parttime_teams where user_id = new.user_id and team_id = new.team_id) then
      raise exception 'the assignee must belong to the seat''s team';
    end if;
    if tg_op = 'UPDATE'
      and (auth.jwt() ->> 'role') is distinct from 'service_role'
      and not is_admin() and not is_manager() then
      raise exception 'only an admin or manager can reassign a seat';
    end if;
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public;

-- changing home team moves only the OLD HOME team's seats
create or replace function trg_profiles_move_seats() returns trigger as $$
declare
  s record;
  free_slot int;
begin
  if new.team_id is null then
    delete from customer_assignments where user_id = new.id and team_id = old.team_id;
    return null;
  end if;
  delete from parttime_teams where user_id = new.id and team_id = new.team_id;
  for s in select id, customer_id from customer_assignments where user_id = new.id and team_id = old.team_id loop
    select min(n) into free_slot
    from generate_series(1, 3) as n
    where not exists (
      select 1 from customer_assignments x
      where x.customer_id = s.customer_id and x.team_id = new.team_id and x.slot = n
    );
    if free_slot is null then
      delete from customer_assignments where id = s.id;
    else
      update customer_assignments set team_id = new.team_id, slot = free_slot where id = s.id;
    end if;
  end loop;
  return null;
end;
$$ language plpgsql security definer set search_path = public;

-- "this person holds a seat on this customer under my team"
create or replace function holds_seat_in_my_team(cid uuid, uid uuid) returns boolean as $$
  select exists (
    select 1 from customer_assignments
    where customer_id = cid and user_id = uid and team_id = my_team_id()
  );
$$ language sql security definer stable set search_path = public;

-- additive (permissive) policies: they only widen, existing ones stay
create policy "profiles_select_parttime" on profiles for select using (
  exists (select 1 from parttime_teams p where p.user_id = profiles.id and p.team_id = my_team_id())
);
create policy "activities_select_parttime" on activities for select using (
  holds_seat_in_my_team(activities.customer_id, activities.user_id)
);
create policy "activities_delete_parttime" on activities for delete using (
  is_manager() and holds_seat_in_my_team(activities.customer_id, activities.user_id)
);
create policy "removal_requests_select_parttime" on removal_requests for select using (
  holds_seat_in_my_team(removal_requests.customer_id, removal_requests.requested_by)
);
create policy "removal_requests_update_parttime" on removal_requests for update using (
  is_manager() and holds_seat_in_my_team(removal_requests.customer_id, removal_requests.requested_by)
);
create policy "assignment_events_select_parttime" on assignment_events for select using (
  is_manager() and holds_seat_in_my_team(assignment_events.customer_id, assignment_events.user_id)
);
create policy "stage_events_select_parttime" on stage_events for select using (
  is_manager() and holds_seat_in_my_team(stage_events.customer_id, stage_events.user_id)
);

commit;

-- Rollback: drop the *_parttime policies; re-create protect_seat_row and
-- trg_profiles_move_seats from the Phase 3c block; drop function
-- holds_seat_in_my_team(uuid, uuid), trg_parttime_guard() cascade;
-- drop table parttime_teams. Remove part-time seats first.
```

- [ ] **Step 3: User backs up, runs it, then verifies**

```sql
select count(*) from parttime_teams;                                   -- 0
select count(*) from pg_policies where policyname like '%_parttime';    -- 7
```

- [ ] **Step 4: Commit** — `git commit -m "Part-time sales: SQL migration block"`

---

### Task 3: Load the rows and let Admin edit them

**Files:** Modify `lib/store.tsx`, `app/(dashboard)/admin/users/page.tsx`, `netlify/functions/sweep-auto-assign.mts`

**Interfaces:**
- Consumes: `attachParttime`, `ParttimeTeam`
- Produces: store `users` carry `parttimeTeamIds`; `setParttimeTeam(userId: string, teamId: string, on: boolean): void`

- [ ] **Step 1: Store state.** In `lib/store.tsx` import `attachParttime` from `./membership` and the `ParttimeTeam` type. Add next to the other mappers:

```ts
function mapParttimeTeam(row: { user_id: string; team_id: string }): ParttimeTeam {
  return { userId: row.user_id, teamId: row.team_id };
}
```

Replace `const [users, setUsers] = useState<User[]>([]);` with:

```ts
  const [rawUsers, setUsers] = useState<User[]>([]);
  const [parttimeTeams, setParttimeTeams] = useState<ParttimeTeam[]>([]);
  const users = useMemo(() => attachParttime(rawUsers, parttimeTeams), [rawUsers, parttimeTeams]);
```

Add a loader beside `loadTeams`:

```ts
  async function loadParttimeTeams() {
    const { data } = await createClient().from("parttime_teams").select("*");
    setParttimeTeams((data ?? []).map(mapParttimeTeam));
  }
```

Call `await loadParttimeTeams();` right after each `loadCustomerAssignments()` call (initial load and `login`). Add to the Realtime `entries`:

```ts
      { table: "parttime_teams", setState: (fn) => setParttimeTeams(fn), mapRow: mapParttimeTeam, keyOf: (x) => `${x.userId}|${x.teamId}` },
```

- [ ] **Step 2: Setter.** Add after `updateUserTeam`, add to the `Store` interface and the `value` object:

```ts
  function setParttimeTeam(userId: string, teamId: string, on: boolean) {
    const row = { userId, teamId };
    const same = (r: ParttimeTeam) => r.userId === userId && r.teamId === teamId;
    const add = () => setParttimeTeams((prev) => [...prev.filter((r) => !same(r)), row]);
    const remove = () => setParttimeTeams((prev) => prev.filter((r) => !same(r)));
    (on ? add : remove)();
    const table = createClient().from("parttime_teams");
    const write = on
      ? table.insert({ user_id: userId, team_id: teamId })
      : table.delete().eq("user_id", userId).eq("team_id", teamId);
    write.then(({ error }) => {
      if (!error) return;
      (on ? remove : add)();
      alert(`Could not save Part-time Sales: ${error.message}`);
    });
  }
```
```ts
  setParttimeTeam: (userId: string, teamId: string, on: boolean) => void;
```

- [ ] **Step 3: User Control.** In `app/(dashboard)/admin/users/page.tsx` take `setParttimeTeam` from `useStore()`. Replace `<div style={{ color: "#6b7280" }}>{teamName(u.teamId)}</div>` with:

```tsx
            <div style={{ color: "#6b7280" }}>
              {teamName(u.teamId)}
              {u.role !== "ADMIN" && (
                <details style={{ fontSize: 12, marginTop: 2 }}>
                  <summary style={{ cursor: "pointer" }}>
                    Part-time Sales: {u.parttimeTeamIds.length ? u.parttimeTeamIds.map(teamName).join(", ") : "—"}
                  </summary>
                  {teams.filter((t) => t.id !== u.teamId).map((t) => (
                    <label key={t.id} style={{ display: "flex", gap: 6, padding: "2px 0" }}>
                      <input
                        type="checkbox"
                        checked={u.parttimeTeamIds.includes(t.id)}
                        onChange={(e) => setParttimeTeam(u.id, t.id, e.target.checked)}
                      />
                      {t.name}
                    </label>
                  ))}
                </details>
              )}
            </div>
```

- [ ] **Step 4: Sweep.** In `netlify/functions/sweep-auto-assign.mts` import `{ attachParttime }` from `../../lib/membership.ts`, and replace `const users = (profileRows ?? []).map(mapProfile);` with:

```ts
  const { data: parttimeRows, error: parttimeError } = await supabase.from("parttime_teams").select("user_id, team_id");
  if (parttimeError) throw parttimeError;
  const users = attachParttime(
    (profileRows ?? []).map(mapProfile),
    (parttimeRows ?? []).map((r) => ({ userId: r.user_id as string, teamId: r.team_id as string }))
  );
```

- [ ] **Step 5: Verify** — `npx tsc --noEmit` passes. In the preview, as Admin: tick a team, reload, still ticked; untick, reload, gone.

- [ ] **Step 6: Commit** — `git commit -m "Part-time sales: load memberships and Admin checkboxes"`

---

### Task 4: Assign pickers and seat team

**Files:** Modify `app/(dashboard)/customers/[id]/page.tsx:597`, `app/(dashboard)/customers/page.tsx:134-172`, `lib/store.tsx` (`addCustomer`)

**Interfaces:** Consumes `inTeam`, `seatTeamFor` from `@/lib/membership` (`./membership` in the store).

- [ ] **Step 1: Customer page.** Replace `u.teamId === seatTeamId` with `inTeam(u, seatTeamId)`.

- [ ] **Step 2: Customer list.** In both `assigneeOptions` and `dupeCandidates` replace
`(currentUser?.role === "ADMIN" || u.teamId === currentUser?.teamId)` with
`(currentUser?.role === "ADMIN" || inTeam(u, currentUser?.teamId))`.

In `assignExisting` replace from `if (!user?.teamId) return;` to the `reassignCustomer` call with:

```ts
    if (!user?.teamId || !currentUser) return;
    const seatTeamId = seatTeamFor(user, currentUser, c.createdByTeamId)!;
    const taken = new Set(c.assignments.filter((s) => s.teamId === seatTeamId).map((s) => s.slot));
    const slot = ([1, 2, 3] as const).find((n) => !taken.has(n));
    if (!slot) {
      alert(`${teams.find((t) => t.id === seatTeamId)?.name ?? "That team"} already has all 3 seats on this customer.`);
      return;
    }
    setAssigning(true);
    const result = reassignCustomer(c.id, seatTeamId, slot, userId);
```

- [ ] **Step 3: New customer.** In `addCustomer`, replace `const teamId = users.find((u) => u.id === a.userId)!.teamId!;` with:

```ts
      const assignee = users.find((u) => u.id === a.userId)!;
      const teamId = currentUser ? seatTeamFor(assignee, currentUser, currentUser.teamId)! : assignee.teamId!;
```

- [ ] **Step 4: Verify** — `npx tsc --noEmit`. Preview as the SK manager: the part-time person appears by name only, assigning saves, reload keeps it, and it shows in that person's My Customers.

- [ ] **Step 5: Commit** — `git commit -m "Part-time sales: assignable in extra teams"`

---

### Task 5: Second team leader's views

**Files:** Modify `lib/inactiveListings.ts:111-148`, `lib/inactiveListings.check.ts`, `components/InactiveListingsBrowser.tsx:59-60`, `components/RemovalApprovalsBrowser.tsx:43-44`, `components/MainNav.tsx`, `lib/store.tsx` (`deleteAssigneeActivities` and its removal-approval caller)

- [ ] **Step 1: Failing test** — append inside the `scopeSlotAgesToViewer` section of `lib/inactiveListings.check.ts`:

```ts
{
  const ptAges = [{ customerId: "k", slot: 1 as const, userId: "pt", pool: "ACTIVE" as const, daysStale: 9, hasPendingTask: false }];
  const ptUsers = [{ id: "pt", teamId: "team-9" }];
  const seats = [{ id: "k", assignments: [{ id: "a", customerId: "k", teamId: "team-1", slot: 1 as const, userId: "pt", pool: "ACTIVE" as const, poolSince: null, stageId: null }] }];
  const viewer = { id: "mgr-1", role: "MANAGER" as const, teamId: "team-1" };
  assert.strictEqual(scopeSlotAgesToViewer(ptAges, ptUsers, viewer, seats).length, 1);
  assert.strictEqual(scopeSlotAgesToViewer(ptAges, ptUsers, { ...viewer, teamId: "team-2" }, seats).length, 0);
}
```
Run `node --experimental-strip-types lib/inactiveListings.check.ts` — expected FAIL (`0 !== 1`).

- [ ] **Step 2: Implement.** Add a 4th parameter and widen the MANAGER branch; pass `customers` from `warnZoneSlotsFor`.

```ts
export function scopeSlotAgesToViewer(
  ages: SlotAge[],
  users: Pick<User, "id" | "teamId">[],
  viewer: Pick<User, "id" | "role" | "teamId">,
  customers: Pick<Customer, "id" | "assignments">[] = []
): SlotAge[] {
  if (viewer.role === "ADMIN") return ages;
  if (viewer.role === "MANAGER") {
    const teamUserIds = new Set(users.filter((u) => u.teamId === viewer.teamId).map((u) => u.id));
    const teamSeats = new Set(
      customers.flatMap((c) => c.assignments.filter((s) => s.teamId === viewer.teamId).map((s) => `${c.id}|${s.userId}`))
    );
    return ages.filter((a) => teamUserIds.has(a.userId) || teamSeats.has(`${a.customerId}|${a.userId}`));
  }
  return ages.filter((a) => a.userId === viewer.id);
}
```
In `warnZoneSlotsFor`: `return scopeSlotAgesToViewer(ages, users, viewer, customers).filter(...)`. Re-run: PASS.

- [ ] **Step 3: Member dropdowns.** In both browsers, for a MANAGER viewer use `inTeam(u, currentUser.teamId)` instead of `u.teamId === currentUser.teamId` when building the member pool. The admin Team filter stays on home team.

- [ ] **Step 4: Nav badge.** In `MainNav.tsx` replace the body of `teamNewStageCount`'s return with a team-seat count, so part-time seats are included:

```ts
    const mine = new Set(users.filter((u) => u.teamId === currentUser.teamId).map((u) => u.id));
    const defaultStage = stages.find((s) => s.isDefault);
    if (!defaultStage) return 0;
    return customers.filter((c) =>
      c.assignments.some((s) => (mine.has(s.userId) || s.teamId === currentUser.teamId) && s.stageId === defaultStage.id) &&
      !removalRequests.some((r) => r.customerId === c.id && r.requestedBy === currentUser.id && r.status === "PENDING")
    ).length;
```

- [ ] **Step 5: Order the removal writes.** The new delete policy needs the seat to still exist, so the activity delete must finish before the seat is cleared. In `deleteAssigneeActivities` replace the `supabase...then(() => {});` line and make the function return it:

```ts
  function deleteAssigneeActivities(customerId: string, userId: string) {
    setActivities((prev) => prev.filter((a) => !(a.customerId === customerId && a.authorUserId === userId)));
    return createClient().from("activities").delete().eq("customer_id", customerId).eq("user_id", userId);
  }
```
In the removal approval block:

```ts
          deleteAssigneeActivities(request.customerId, request.requestedBy).then(() =>
            reassignCustomer(request.customerId, seat.teamId, seat.slot, null)
          );
```
Check other callers with `grep -n deleteAssigneeActivities lib/store.tsx`; a Supabase query only runs when awaited or `.then`-ed, so each other caller needs `.then(() => {})` or the same chaining.

- [ ] **Step 6: Verify** — all `lib/*.check.ts` pass, `npx tsc --noEmit`, `npm run build`.

- [ ] **Step 7: Commit** — `git commit -m "Part-time sales: second team leader sees their seats"`

---

### Task 6: End-to-end test and release

- [ ] Accounts: Admin, leader A (home team), leader B, part-time person P (home A, part-time B). Use test accounts and test customers only.
- [ ] P appears in leader B's picker; assign; P sees the customer in My Customers and can log, change stage and pool.
- [ ] Leader B sees P's log on that customer, and does not see P's logs on a team A customer.
- [ ] P requests removal; leader B approves; seat and P's logs are gone after reload.
- [ ] Unticking B while P holds a B seat shows the error and stays ticked; after reassigning, unticking works.
- [ ] Move P's home team to C: A seats move to C, B seats stay. Move back.
- [ ] A normal (non part-time) salesperson behaves as before.
- [ ] Release order: backup → SQL (Task 2) → deploy app.

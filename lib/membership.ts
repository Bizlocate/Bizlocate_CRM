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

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

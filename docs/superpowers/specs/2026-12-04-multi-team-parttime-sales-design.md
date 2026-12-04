# 一个账号当多个 team 的 Part-time Sales：设计

日期：2026-12-04 · 状态：待审阅（还没改任何系统代码）

## 目标

一个账号保留主 team 和原本的 role（例如 Sueki 继续当 Sueki Team 的 manager），同时可以在其他多个 team 当 sales 接客户。

## 规则

1. Admin 在 User Control 里，为每个账号勾选 0 个或多个 Part-time Sales team。主 team 不能勾。
2. 被勾的 team，leader 的派客户名单出现这个人，只显示名字，不加任何标记。
3. Auto-assign 在被勾的 team 也轮到他。
4. Seat 记在客户那一边的 team，用那个 team 的 slot。同一客户一个账号最多一个 seat（现有限制）。
5. My Customers 显示所有派给他的客户。
6. 主 team、manager 权限、新开客户归属（主 team）不变。他对 part-time team 没有管理权限。
7. Auto Assign 开关和 Active / Potential pool 上限：一个账号一份，所有 team 合计。
8. 在某 team 还持有 seat 时，不能取消那个 team 的勾。要先由 leader 转走。

## 资料

新表 `parttime_teams (user_id, team_id)`，primary key 两栏合起来；user 或 team 删除时一起删。所有登录用户可读，只有 Admin 可写。要进 Realtime。

## Database 改动

| 现有项目 | 问题 | 改成 |
|---|---|---|
| `protect_seat_row` | seat 的 team 必须等于持有人的主 team | 主 team 或 part-time team |
| `trg_profiles_move_seats` | 换主 team 会搬走**全部** seat | 只处理旧主 team 的 seat；part-time seat 不动。新主 team 原本是 part-time team 时，删掉那一行勾选 |
| `activities_select` | 只按作者的主 team | 另外允许：作者在这个客户上持有我 team 的 seat |
| `activities_delete` | 同上 | 同上（manager） |
| `removal_requests_select` / `_update` | 同上 | 另外允许：申请人在这个客户上的 seat 属于我的 team。Seat 已经不在时，由主 team manager 或 Admin 处理 |
| `profiles`、`assignment_events`、`stage_events` 读取 | 按主 team | 把我 team 的 part-time sales 算进来 |
| 新增 | 还有 seat 时不能删勾选 | `parttime_teams` 的 delete trigger |

执行前要先读 Supabase 上实际的 `pg_policies`，`schema.sql` 不保证等于正式环境。

## App 改动

先加一个共用函数「这个人是否属于这个 team（主或 part-time）」，下面都用它。

- User Control：勾选框。
- Customer 页派 seat（`customers/[id]/page.tsx`）：候选名单。
- Customer 列表派人（`customers/page.tsx`）：名单，以及 seat 记在哪个 team。
- 新开客户时派人（`store.tsx`）：seat 记在哪个 team。
- Auto-assign（`autoSecondAssign.ts`、`sweep-auto-assign.mts`）：候选人加入 part-time sales。
- Removal 批准（`store.tsx`）：先删跟进记录，再清 seat。
- Removal Approvals、Inactive Listings、导航 badge：第二个 team 的 leader 要看得到自己客户上的项目。

**Seat 记在哪个 team：** Manager 派人时记自己的 team。Admin 派人时，如果被派的人属于客户的 "Created by" team 就记那个 team，否则记他的主 team。

## 这一版不做

- Dashboard 和 Agent Logs 的人员名单仍然只列主 team 成员。第二个 team 的 leader 在客户页看得到跟进，但统计里没有这个人。
- Blasting 相关名单不改。
- Part-time team 没有任何管理权限。

## 已知影响

- 在多个 team 轮派，拿到的客户会比别人多，靠 pool 上限控制。
- 主 team 的同事按现有规则看得到这个人写的跟进，包括他在其他 team 客户上写的。
- 两个同名的人在名单里分不出来。

## 测试

- `autoSecondAssign.check.ts`：part-time 会轮到、开关关掉不轮、满上限跳过、已有 seat 不重复。
- 手动用两个 leader 账号和一个 part-time 账号：派人、跟进可见、removal request 批准、换主 team、取消勾选。

## 上线

先备份，在 Supabase 手动跑 SQL，确认成功后才部署代码。

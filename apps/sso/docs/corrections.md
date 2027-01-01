# Corrections and other changes by IT

Some changes a member asks for wait for IT ([member-data.md](member-data.md)
section 1b): a **later** expected graduation and a **different** study level,
from the account pages. Program studi never waits: the member's change applies
at once. The lifecycle job ([tools/lifecycle/](../tools/lifecycle/README.md))
puts them in `ppi.member_corrections`; its daily summary shows how many wait
("Corrections waiting for IT").

**Study corrections are decided in the IT panel** (it.ppiirlandia.com, role
`it`): it lists them, accepts or refuses them, and logs every change in
`ppi.it_changes` by itself.

**SQL in the admin session is only for:**

- a **campus email** correction (the member asks IT by email);
- an **emergency**, when the panel is down or cannot make the change.

Run SQL as `logto`, with `psql` in the admin session, **not** the Neon SQL
editor (it keeps query history). Values you see are member data: do not copy
them anywhere else.

## Log it: every change IT makes by SQL

The privacy notice (v1.4, section 5) says every change IT makes to
membership data is logged: who, what, when. The panel does it for its
changes; by SQL, **you** do it, in the **same transaction** as the change:

```sql
insert into ppi.it_changes (actor_id, user_id, action, field, old_value, new_value)
values (:'actor', :'member', 'accept_correction', 'study_level', 'bachelor', 'master');
```

- `actor_id`: the IT lead's **Logto user ID** (Logto console > Users), not a
  name or email. **Never leave it out:** the database would then write
  `sistem`, which means the lifecycle job (student to alumni, MEM-16), and
  refuse the row.
- `action`: `approve_signup`, `set_role`, `set_membership_type`,
  `set_automatic`, `accept_correction` or `refuse_correction`.
- `field`: `role`, `membership_type`, `university`, `study_level`,
  `expected_graduation`, `programme_length` or `campus_email`.
- `old_value`, `new_value`: the values before and after (at most 200
  characters). For a campus email leave both empty (`null`): the address is
  already in `ppi.member_emails`, the log needs no copy.

Kept 1 year, then the lifecycle job deletes it. When the member's account is
deleted, the row stays without the member ID and values (who, what, when).

Set the two IDs once per session, so they are not typed into each statement:

```sql
\set actor 'IT_LEAD_LOGTO_USER_ID'
\set member 'MEMBER_LOGTO_USER_ID'
```

## Campus email

```sql
begin;

update ppi.member_emails set email = lower(:'new_email'), verified_at = null
 where user_id = :'member' and kind = 'campus';

insert into ppi.it_changes (actor_id, user_id, action, field)
values (:'actor', :'member', 'accept_correction', 'campus_email');

commit;
```

`update` must say `UPDATE 1` and the insert `INSERT 0 1`; otherwise type
`rollback;` instead of `commit;`. If the campus email is also the sign-in
email, change it in the Logto console (Users) too. Set the address with
`\set new_email 'ADDRESS'` first.

## Emergency: a study correction without the panel

List what waits:

```sql
select c.id, c.user_id, c.field, c.proposed, c.requested_at,
       m.university, m.study_level, to_char(m.expected_graduation, 'YYYY-MM') as graduation, m.programme_length
  from ppi.member_corrections c
  join ppi.members m using (user_id)
 where c.decided_at is null
 order by c.requested_at;
```

Accept one: replace `42` with its `id`, run only the `update ppi.members`
line for its `field`, and log it with the old and new value:

```sql
begin;

-- field = study_level
update ppi.members m set study_level = c.proposed, updated_at = now()
  from ppi.member_corrections c
 where c.id = 42 and c.field = 'study_level' and c.decided_at is null and m.user_id = c.user_id;

-- field = expected_graduation (proposed is YYYY-MM)
update ppi.members m set expected_graduation = (c.proposed || '-01')::date, updated_at = now()
  from ppi.member_corrections c
 where c.id = 42 and c.field = 'expected_graduation' and c.decided_at is null and m.user_id = c.user_id;

update ppi.member_corrections set decided_at = now(), accepted = true
 where id = 42 and decided_at is null;

insert into ppi.it_changes (actor_id, user_id, action, field, old_value, new_value)
values (:'actor', :'member', 'accept_correction', 'study_level', 'OLD', 'NEW');

commit;
```

Refuse one:

```sql
begin;
update ppi.member_corrections set decided_at = now(), accepted = false
 where id = 42 and decided_at is null;
insert into ppi.it_changes (actor_id, user_id, action, field)
values (:'actor', :'member', 'refuse_correction', 'study_level');
commit;
```

Each statement must change exactly 1 row; otherwise `rollback;`. Tell the
member why, by email, if needed.

## What happens next

- The next lifecycle run removes the member's request from their
  `customData` and shows the official values on the account pages again.
- Membership type follows the new graduation month or programme length on
  the same run.
- Decided corrections are deleted 30 days after the decision, log rows after
  1 year (both by the job).

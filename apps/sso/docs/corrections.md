# Reviewing study corrections (IT)

Some changes a member asks for wait for IT ([member-data.md](member-data.md)
section 1b): a **later** expected graduation and a **different** study level,
from the account pages. The lifecycle job ([tools/lifecycle/](../tools/lifecycle/README.md))
puts them in `ppi.member_corrections`; its daily summary shows how many wait
("Corrections waiting for IT"). IT decides in the **admin session**, with
SQL, for now (no console page yet).

Run these as `logto`, with `psql` in the admin session, **not** the Neon SQL
editor (it keeps query history). Values shown here are member data: do not
copy them anywhere else.

## 1. List what waits

```sql
select c.id, c.user_id, c.field, c.proposed, c.requested_at,
       m.university, m.study_level, to_char(m.expected_graduation, 'YYYY-MM') as graduation, m.programme_months
  from ppi.member_corrections c
  join ppi.members m using (user_id)
 where c.decided_at is null
 order by c.requested_at;
```

`proposed` is the value the member asked for; the columns after it are the
official values today. To see who the account is, open the user ID in the
Logto console (Users). Check the change against what the member sent or
what the university confirms.

## 2. Accept one

One transaction: change the official value and mark the correction decided.
Replace `42` with the correction's `id`, and use the line for its `field`.
Each `update` must say `UPDATE 1`; if one says `UPDATE 0`, type `rollback;`
instead of `commit;` and check the `id` and `field`.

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

commit;
```

Run only the `update ppi.members` line that matches the field, then the
`update ppi.member_corrections` line.

## 3. Refuse one

```sql
update ppi.member_corrections set decided_at = now(), accepted = false
 where id = 42 and decided_at is null;
```

Tell the member why, by email, if needed.

## What happens next

- The next lifecycle run removes the member's request from their
  `customData` and shows the official values on the account pages again.
- Membership type follows the new graduation month or programme length on
  the same run.
- Decided corrections are deleted 30 days after the decision (by the job).
- Corrections IT makes on its own (a programme length or campus email a
  member asked for by email) go straight into `ppi.members` or
  `ppi.member_emails`; no correction row is needed.

# Health Manager

A family's shared health record: each member's visits, conditions, medicines, lab results and appointments,
kept by the family on their own server.

## People

**Member**:
One person in the family whose health is recorded. Every account sees every member.
_Avoid_: Patient, profile, user

**Account**:
A sign-in to the app. Accounts belong to the family, not to a member.
_Avoid_: User (for a member)

**Provider**:
A doctor or clinic the family sees. Shared by all members. The UI calls it a
**Doctor**; the code and API keep `provider` (`/providers`, `providerId`).
_Avoid_: clinician

**Care team**:
The providers one member sees, each with the hospital's ID for that member (UHID).

## Record keeping

**Record**:
One dated health event for a member, usually a doctor visit, with its findings and files.
_Avoid_: Visit (as the entity), report, entry

**Record title**:
How a record is named on every screen: its title, else its diagnosis, else its type.

**Attachment**:
A file kept with a record: a scan, report or prescription.

**Condition**:
A diagnosis a member lives with: active, chronic or resolved.
_Avoid_: Disease, problem

**Tracked test**:
A lab test a condition follows; its history is charted on the condition's page.

## Labs

**Lab result**:
One value of one test on one date, with its reference range.

**Test**:
What a lab result measures, named loosely ("HbA1c", "Hb A1C"); names that differ only in case, spacing
or punctuation are the same test.

**Lab history**:
A member's values of one test over time. Its latest value decides whether the test is abnormal.

**Abnormal test**:
A test whose latest value is below or above its reference range.

## Medicines

**Medication**:
A medicine a member takes, with its schedule and dates. Active until completed or stopped.
_Avoid_: Prescription (that is the record's text)

**Schedule type**:
How a medication is taken: daily, as needed (PRN), taper or cycle.

**Slot**:
A named time of day a dose is taken: morning, breakfast, noon, evening, dinner, bedtime.

**Dose schedule**:
The doses due on one day across the active medications, by slot, plus the as-needed medicines in their dates.

## Reminders

**Reminder**:
A note due at a time, optionally for one member, that may repeat.

**Notification**:
A message shown in the app (and pushed to a phone) when a reminder or appointment comes due.

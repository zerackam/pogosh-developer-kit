# Medplum bot example

`pogosh-condition-bot.ts` is a [Medplum Bot](https://www.medplum.com/docs/bots/bot-basics). When a
`Condition` is created or updated it finds the matching Pogosh profile by exact ICD-10 code and writes the
high-yield workup, consult triggers and escalation triggers to the chart as a draft `Communication`.

1. Project Admin, Secrets: add `POGOSH_API_KEY`. Optional: `POGOSH_SETTING`, `POGOSH_BASE_URL`.
2. Create a Bot with the code, Save, Deploy.
3. Create a `Subscription` with criteria `Condition` and channel endpoint `Bot/<bot id>`.

Sent to Pogosh: the condition id, age in years, sex and the setting. No name, birth date or record number.

This example was written against the documented Bot handler signature and secrets API. It has not been run
inside a Medplum project; treat it as a starting point and test it in your own project with synthetic patients.
The same logic, tested, is in `../cds-hooks-adapter/server.mjs`.

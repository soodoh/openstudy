# Automatic device time zone with monotonic Study Days

Each **Collection** persists `timezoneAutomatic` (defaulting to `true` for new **Users** and migrated existing **Collections**) alongside its active IANA `timezone` and `dayRolloverHour`. With **Automatic** enabled, the **Collection**'s active `timezone` follows the device browser's reported IANA time zone while keeping a fixed IANA zone option available in Settings, first-sign-in time zone selection, and invitation redemption. Choosing a fixed zone sets `timezoneAutomatic = false` and stops automatic changes.

## Rules

1. **Open, return, and post-session updates only:** Automatic checks run when the app opens, returns to the foreground (`visibilitychange`, persisted `pageshow`, or window focus after leaving the app), or exits/completes an active study session. Nothing changes during a study session; a detected zone change waits until the session ends. When the active zone changes automatically, the **User** sees a brief status notice. Missing or invalid browser time zones change nothing.
2. **Monotonic Study Day:** Automatic updates never move the **Collection**'s current **Study Day** backwards (`decideAutomaticTimezoneChange` in `packages/scheduler/src/study-day.ts`). If the device's zone is on an earlier **Study Day** than the **Collection**'s active zone (for example, traveling from Tokyo to Los Angeles, or from New York to Los Angeles just after rollover), the **Collection** keeps the current zone until the device's zone catches up to the same **Study Day**, preventing already-due **Cards** from disappearing or re-opening the previous day's limits. Changes that keep the same **Study Day** or move it forwards (for example, Los Angeles to Tokyo) apply immediately.
3. **Device in use wins:** Automatic checks never poll on timers and never react to background **Collection** refreshes or sync pulls. A tab left untouched in the background on another device in a different time zone does not switch the **Collection** back unless the **User** returns to that device and its **Study Day** would not move backwards.
4. **Offline support without conflicts:** When offline, automatic checks enqueue a `study_settings.offline_change` **Pending Change** marked `automatic: true` through the existing offline settings queue, updating the local overlay immediately. On reconnect, the **Instance** re-evaluates the monotonic **Study Day** rule against live state: if **Automatic** was turned off, the zone already matches, or the move would now go backwards, the **Pending Change** settles cleanly instead of raising a Sync Hub conflict. Automatic timezone moves are recorded in replica history as non-user timezone changes so **Reviews** queued before or after an automatic move verify on their recorded **Study Day** without holding or conflicting with ratings.
5. **Immutable Review history:** Past **Reviews** keep the **Study Day** stamped when they were recorded (ADR-0014).

## Considered Options

- **Store `"auto"` in `collections.timezone` and compute Study Day solely from the client clock:** Breaks server-side scheduling, background jobs, and **Instance**-authoritative sync when no browser is connected, and cannot enforce the monotonic **Study Day** guard across devices.
- **Let every background sync pull or tab poll overwrite `collections.timezone`:** Causes two open devices in different zones to flip the **Collection** back and forth and risks moving the **Study Day** backwards mid-session.

## Consequences

- Flying west (Asia to the Americas) repeats a calendar date without regressing the **Study Day**; once the destination catches up to the current **Study Day**, the next open/return switches to the local zone.
- Flying east can advance the **Study Day** immediately and skip a calendar date (streak protection across skipped dates is out of scope).
- Privacy-focused browsers that always report `UTC` will follow `UTC` under **Automatic**; Settings explicitly notes that those browsers should choose a fixed time zone instead.
- Public REST API (`/api/v1`) endpoints do not expose or mutate time zone preferences.
- Existing **Collections** that have not yet answered first-sign-in time zone selection (`timezone_awaiting_choice = 1`) still block study and refuse automatic updates until the **User** confirms their initial choice (which preselects **Automatic** with the detected browser zone).

Decision details: [Add an Automatic time zone that follows the User's device](https://github.com/soodoh/openstudy/issues/285).

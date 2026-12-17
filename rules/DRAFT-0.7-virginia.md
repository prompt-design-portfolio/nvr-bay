# Draft rules 0.7 for the Virginia Chesapeake: for Corey and James

**Status: proposed. Nothing in Virginia rates on the public map until both of
you approve this (decision D12).** Virginia is also switched off for the
public (`config/groups/va.json`, `public: false`), so the map you see today
does not change. Written 17 Dec 2026 from the Stage 1 plan you approved
(sections 3 to 5).

The rules live in `rules/groups/va/overlay.yaml`. It keeps every Maryland
number and changes only what is listed below, for Virginia water only.
Maryland keeps reading its own files: nothing here moves a Maryland rating.

## What you need to decide

Tick or change each line, then both of you say yes.

1. **Use Maryland DNR's fish biology for Virginia water (D10).** Every number
   the rules cite comes from a Maryland DNR page. Proposed: use them for
   Virginia too, and label each "Maryland DNR source, used for Virginia
   water", until a Virginia page is read. Yes / no.
2. **Months in Virginia water (D11).** Proposed changes, all NVR judgement
   (no Virginia source read):
   - Croaker: April to October (Maryland: May to October). The Bay
     Program's guide says March to October.
   - Summer flounder: May to October (Maryland: June to September).
   - Black drum: April to June, as in Maryland. **Question:** the Bay
     Program's guide says black drum stay in the lower Bay until late
     autumn. Add September to November in Virginia? Yes / no.
   - Everything else keeps its Maryland months.
3. **Speckled trout in Virginia.** VMRC closed recreational harvest from
   1 April to 30 June 2026 (confirmed by VMRC's 2026 regulation card, dated
   May 2026: "Closed 4/1 – 6/30"; Corey sent the link on 17 Dec 2026:
   https://webapps.mrc.virginia.gov/public/reports/FinfishRegCardMay2026.pdf). The map has no season calendar for speckled
   trout, so today it would rate them in those months. **Question:** give
   speckled trout a Virginia season calendar like striped bass (you enter
   the periods), or leave April to June unrated in Virginia, or keep as
   proposed? Whether VMRC repeats the closure in 2027 is not known.
3b. **Cobia in Virginia.** The same card gives VMRC's cobia season as
   15 June to 20 September. The map rates cobia June to September, so in
   Virginia it would rate them on 1 to 14 June and 21 to 30 September, when
   the season is closed. **Question:** leave cobia unrated in Virginia
   outside 15 June to 20 September (by date, not month), give cobia a
   Virginia season calendar you enter, or keep June to September?
   (The card gives no striped bass dates; it says "See Regulations", so
   the striped bass periods still come from VMRC's regulation pages.)
4. **Which fish are rated in which part of Virginia (D11).** Proposed:

   | Fish | Va. North | Bay Mouth | York | James | Agency |
   | --- | --- | --- | --- | --- | --- |
   | Striped bass | yes | yes | yes | yes | VMRC (your season calendar) |
   | White perch | yes | no | yes | yes | Virginia DWR |
   | Blue catfish | yes | no | yes | yes | Virginia DWR |
   | Croaker, spot, bluefish, Spanish mackerel, red drum, cobia, speckled trout, summer flounder, black drum | yes | yes | yes | yes | VMRC |
   | Channel catfish, largemouth bass, snakehead, yellow perch | no | no | no | no | Virginia DWR |

   The four freshwater fish are **not rated in Virginia in Stage 1**: little
   tidal fresh water lies inside the map's edge. This is a judgement; no
   salinity check was made. Blue catfish switch off above 17 salinity by
   their own rule, so they rate only up the rivers.
5. **New fish for Virginia (you choose; none is added yet).** Each has its
   own VMRC chapter. A fish you add starts as "base" (NVR's judgement plus
   the Bay Program's guide) until you approve its numbers.
   - Grey trout (weakfish)
   - Tautog (VMRC closure 16 May to 30 June)
   - Black sea bass
   - Sheepshead
   - Spadefish
   - Suggested to leave out, mostly ocean fish: king mackerel, amberjack.
     Not checked: triggerfish, kingfish.
6. **Agency per fish.** Saltwater fish follow VMRC. Freshwater fish in
   Virginia's tidal rivers (catfish, perch, largemouth, snakehead) follow
   Virginia DWR. On the map this changes the striped bass line and link
   only; no other fish has a season calendar.
7. **Striped bass in Virginia.** The heat follows your season calendar,
   VMRC periods only. With no VMRC period entered, Virginia shows "Striped
   bass: check VMRC's current rules." with VMRC's link, and no striped bass
   heat. You enter the VMRC periods in NVR HQ; no program writes them.
   - **Check in a browser first:** VMRC's summary page
     (https://mrc.virginia.gov/regulations/swrecfishingrules.shtm) refused
     automated reads, so its address is not confirmed. The regulation text
     is in the Virginia Administrative Code, 4VAC20-252.
   - From the regulation text, for reference only (not entered): 2026 Bay
     season 16 May to 15 June and 4 October to 31 December, slot 19 to 24
     inches, 1 fish. What VMRC allows outside those dates (catch and
     release, or no targeting) is not in the text read. 2027 dates are not
     published in what was read.

## What is reused unchanged

- Tide, current, light, structure and depth scoring.
- The five rating words, their thresholds and the grading spread.
- Partial ratings and their cap (Good), and the hour cap by part of the Bay.
- The "Working for it / against it" reasons.
- The wind, wave and warning flags (`rules/shared/conditions.yaml`). The
  4 ft wave line is already NWS Wakefield's; Wakefield's Small Craft
  Advisory starts at 18 knots, like Sterling's.
- The temperature and salinity numbers, under item 1.

## What is new for Virginia (already built this way, on the branch)

- **Virginia is graded on its own.** It has its own report and its own
  ratings run, so the day's cut points, the Bay-wide fallback for partial
  caps and the Bay median water temperature are worked out from Virginia
  places and stations only. Maryland's stay exactly as they are.
- **Stations.** Virginia places use Virginia stations only. The plan also
  proposed Lewisetta and the Potomac-mouth buoy for places near the line;
  they are not in Virginia's station list yet.
- **The rules version.** Virginia's files show version 0.7-va, status
  "proposed", reviewed by nobody yet, with the Maryland version they build
  on.

## What both of you approve

- Items 1 to 7 above, as proposed or as you change them.
- Then: `status: approved` and `reviewed_by: [Corey, James]` in
  `rules/groups/va/overlay.yaml`.
- At the same time, if you wish: James's yes to rules 0.5 and 0.6 for
  Maryland, which is still not recorded.
- Switching Virginia on for the public is a separate yes (`public: true`),
  after you have seen the preview.

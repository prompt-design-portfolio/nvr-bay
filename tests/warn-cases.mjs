// Weather warnings for the tests of the one warnings bar and the warnings
// screen (Corey, 16 Dec 2026). Made up for the tests, on the Weather
// Service's real Maryland marine zones (site/map/marine-zones.json); never
// shown on the site.
//
// LIVE is the live-site case Corey saw on 16 Dec 2026 (twelve bars from the
// day before): four kinds, each repeated for three areas, four of them
// already over at 10:30 pm on Mon 14 Dec. Eight are in force:
//   Small Craft Advisory  Upper, Middle, Lower+Potomac  to Tue 6 pm
//   Gale Warning          Middle, Lower+Potomac         to Tue 6 am  (Upper ended 9 pm)
//   Gale Watch            Upper                         to Wed 6 am  (Middle, Lower+Potomac ended 8 pm)
//   Dense Fog Advisory    Upper, Lower+Potomac          to Tue 10 am (Middle ended 9 pm)
// TWELVE adds a fourth area (the Eastern Shore rivers) to the in-force kinds
// for twelve in force, sixteen in the file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MZ = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/marine-zones.json'), 'utf8'));
export const AREAS = {
  U: { zones: ['ANZ530', 'ANZ531', 'ANZ538'], regions: ['upper'] },
  M: { zones: ['ANZ532', 'ANZ533', 'ANZ542'], regions: ['middle'] },
  LP: { zones: ['ANZ534', 'ANZ535', 'ANZ536', 'ANZ537'], regions: ['lower', 'potomac'] },
  E: { zones: ['ANZ539', 'ANZ540', 'ANZ541', 'ANZ543'], regions: ['upper', 'middle', 'lower'] },
};
export const warning = (event, ar, until, severity) => ({
  event, severity, headline: `${event} (test) for ${ar}`, area: AREAS[ar].zones.map(z => MZ.zones[z]).join('; '),
  zones: AREAS[ar].zones, ends: until, expires: until, until, sent: '2026-12-14T15:00:00-05:00', regions: AREAS[ar].regions,
  link: `https://forecast.weather.gov/shmrn.php?mz=${AREAS[ar].zones[0].toLowerCase()}`,
});
export const AT = '2026-12-14T22:30:00-05:00';
const TUE6PM = '2026-12-15T18:00:00-05:00', TUE6AM = '2026-12-15T06:00:00-05:00', WED6AM = '2026-12-16T06:00:00-05:00', TUE10AM = '2026-12-15T10:00:00-05:00';
const ENDED9 = '2026-12-14T21:00:00-05:00', ENDED8 = '2026-12-14T20:00:00-05:00';
export const LIVE = [
  warning('Small Craft Advisory', 'U', TUE6PM, 'Minor'), warning('Small Craft Advisory', 'M', TUE6PM, 'Minor'), warning('Small Craft Advisory', 'LP', TUE6PM, 'Minor'),
  warning('Gale Warning', 'U', ENDED9, 'Moderate'), warning('Gale Warning', 'M', TUE6AM, 'Moderate'), warning('Gale Warning', 'LP', TUE6AM, 'Moderate'),
  warning('Gale Watch', 'U', WED6AM, 'Moderate'), warning('Gale Watch', 'M', ENDED8, 'Moderate'), warning('Gale Watch', 'LP', ENDED8, 'Moderate'),
  warning('Dense Fog Advisory', 'U', TUE10AM, 'Minor'), warning('Dense Fog Advisory', 'M', ENDED9, 'Minor'), warning('Dense Fog Advisory', 'LP', TUE10AM, 'Minor'),
];
export const TWELVE = [...LIVE, warning('Small Craft Advisory', 'E', TUE6PM, 'Minor'), warning('Gale Warning', 'E', TUE6AM, 'Moderate'), warning('Gale Watch', 'E', WED6AM, 'Moderate'), warning('Dense Fog Advisory', 'E', TUE10AM, 'Minor')];
// Map centres, each over water in one zone, and what the bar must name there at 10:30 pm Mon.
export const CENTRES = {
  upper: { c: [-76.4, 39.15], zone: 'ANZ531', part: 'Upper Bay', live: 'Gale Watch · Upper Bay · until Wed 6 am' },
  middle: { c: [-76.45, 38.85], zone: 'ANZ532', part: 'Middle Bay', live: 'Gale Warning · Middle Bay · until Tue 6 am' },
  lower: { c: [-76.25, 38.15], zone: 'ANZ534', part: 'Lower Bay', live: 'Gale Warning · Lower Bay · until Tue 6 am' },
  potomac: { c: [-77.05, 38.38], zone: 'ANZ536', part: 'Tidal Potomac', live: 'Gale Warning · Tidal Potomac · until Tue 6 am' },
};

// LIVE15 is the live site's own file at 9 am on Tue 15 Dec 2026, as the
// Weather Service gave it (copied unchanged from the page's latest.json):
// twelve records, four of them "The Small Craft Advisory has been
// cancelled." Two warnings are in force (Gale Watch to Wed 6 pm, Small
// Craft Advisory to Wed 11 am), each for all four parts of the Bay: two
// lines on the warnings screen.
export const AT15 = '2026-12-15T09:00:00-05:00';
export const LIVE15 = [
  {"event": "Small Craft Advisory", "headline": "The Small Craft Advisory has been cancelled.", "severity": "Minor", "ends": "2026-12-15T18:00:00-05:00", "regions": ["lower"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz534"},
  {"event": "Small Craft Advisory", "headline": "Small Craft Advisory issued December 15 at 5:48AM EST until December 16 at 11:00AM EST by NWS Baltimore MD/Washington DC", "severity": "Minor", "ends": "2026-12-16T11:00:00-05:00", "regions": ["lower"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz534"},
  {"event": "Gale Watch", "headline": "Gale Watch issued December 15 at 5:48AM EST until December 16 at 6:00PM EST by NWS Baltimore MD/Washington DC", "severity": "Moderate", "ends": "2026-12-16T18:00:00-05:00", "regions": ["lower"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz534"},
  {"event": "Small Craft Advisory", "headline": "Small Craft Advisory issued December 15 at 5:48AM EST until December 16 at 11:00AM EST by NWS Baltimore MD/Washington DC", "severity": "Minor", "ends": "2026-12-16T11:00:00-05:00", "regions": ["middle", "potomac"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz532"},
  {"event": "Small Craft Advisory", "headline": "The Small Craft Advisory has been cancelled.", "severity": "Minor", "ends": "2026-12-15T18:00:00-05:00", "regions": ["middle", "potomac"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz532"},
  {"event": "Gale Watch", "headline": "Gale Watch issued December 15 at 5:48AM EST until December 16 at 6:00PM EST by NWS Baltimore MD/Washington DC", "severity": "Moderate", "ends": "2026-12-16T18:00:00-05:00", "regions": ["middle", "potomac"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz532"},
  {"event": "Small Craft Advisory", "headline": "Small Craft Advisory issued December 15 at 5:48AM EST until December 16 at 11:00AM EST by NWS Baltimore MD/Washington DC", "severity": "Minor", "ends": "2026-12-16T11:00:00-05:00", "regions": ["upper", "potomac"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz530"},
  {"event": "Small Craft Advisory", "headline": "The Small Craft Advisory has been cancelled.", "severity": "Minor", "ends": "2026-12-15T18:00:00-05:00", "regions": ["upper", "potomac"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz530"},
  {"event": "Gale Watch", "headline": "Gale Watch issued December 15 at 5:48AM EST until December 16 at 6:00PM EST by NWS Baltimore MD/Washington DC", "severity": "Moderate", "ends": "2026-12-16T18:00:00-05:00", "regions": ["upper", "potomac"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz530"},
  {"event": "Gale Watch", "headline": "Gale Watch issued December 15 at 5:48AM EST until December 16 at 6:00PM EST by NWS Baltimore MD/Washington DC", "severity": "Moderate", "ends": "2026-12-16T18:00:00-05:00", "regions": ["potomac"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz536"},
  {"event": "Small Craft Advisory", "headline": "The Small Craft Advisory has been cancelled.", "severity": "Minor", "ends": "2026-12-15T18:00:00-05:00", "regions": ["potomac"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz536"},
  {"event": "Small Craft Advisory", "headline": "Small Craft Advisory issued December 15 at 5:48AM EST until December 16 at 11:00AM EST by NWS Baltimore MD/Washington DC", "severity": "Minor", "ends": "2026-12-16T11:00:00-05:00", "regions": ["potomac"], "link": "https://forecast.weather.gov/shmrn.php?mz=anz536"},
];

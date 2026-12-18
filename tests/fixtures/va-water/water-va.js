// Made by tools/build-water-mask.mjs; do not edit by hand.
// water.png: water (1) or land (0) in plain longitude and latitude, for the forecast colour.
// water-fill.png: navy over water outside the fine charts, and a land colour where the satellite
// picture is black over land, in the map's projection; its corners.
export const WATER = { src: 'water-va.png', lon0: -78.5, lon1: -74.5, lat0: 35.5, lat1: 38.9 };
export const WATER_FILL = { src: 'water-fill-va.png', coordinates: [[-78.500152,38.9],[-74.499848,38.9],[-74.499848,35.5],[-78.500152,35.5]] };

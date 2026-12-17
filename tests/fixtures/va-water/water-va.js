// Made by tools/build-water-mask.mjs; do not edit by hand.
// water.png: water (1) or land (0) in plain longitude and latitude, for the forecast colour.
// water-fill.png: navy over water outside the fine charts, and a land colour where the satellite
// picture is black over land, in the map's projection; its corners.
export const WATER = { src: 'water-va.png', lon0: -78, lon1: -75, lat0: 36.5, lat1: 38.4 };
export const WATER_FILL = { src: 'water-fill-va.png', coordinates: [[-78.000268,38.4],[-74.999732,38.4],[-74.999732,36.5],[-78.000268,36.5]] };

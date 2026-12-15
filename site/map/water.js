// Made by tools/build-water-mask.mjs; do not edit by hand.
// water.png: water (1) or land (0) in plain longitude and latitude, for the forecast colour.
// water-fill.png: navy over water outside the fine charts, and a land colour where the satellite
// picture is black over land, in the map's projection; its corners.
export const WATER = { src: 'water.png', lon0: -78.2, lon1: -75, lat0: 37.4, lat1: 40.1 };
export const WATER_FILL = { src: 'water-fill.png', coordinates: [[-78.2,40.140699],[-75,40.140699],[-75,37.357707],[-78.2,37.357707]] };

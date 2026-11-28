// Approximate latitude, longitude anchors. Dimensions, including grid spacing,
// are in metres. Rotations give the bearing of the local long streets.
export const districts = {
  uptown: { bearing: 29, block: [235, 82], lot: 22, low: 13, high: 30, density: 0.93, warp: 5 },
  downtown: { bearing: 29, block: [155, 80], lot: 22, low: 17, high: 37, density: 0.91, warp: 7 },
  village: { bearing: 8, block: [122, 83], lot: 19, low: 11, high: 25, density: 0.90, warp: 19 },
  financial: { bearing: -17, block: [122, 96], lot: 31, low: 26, high: 56, density: 0.95, warp: 19 },
  hoboken: { bearing: 12, block: [112, 94], lot: 24, low: 10, high: 25, density: 0.91, warp: 7 },
  jerseyCity: { bearing: -11, block: [147, 112], lot: 30, low: 9, high: 22, density: 0.83, warp: 17 },
  palisades: { bearing: 24, block: [153, 89], lot: 24, low: 8, high: 20, density: 0.79, warp: 24 },
  queens: { bearing: -22, block: [158, 106], lot: 25, low: 8, high: 22, density: 0.87, warp: 13 },
  astoria: { bearing: 18, block: [152, 91], lot: 23, low: 8, high: 21, density: 0.88, warp: 19 },
  greenpoint: { bearing: 34, block: [136, 87], lot: 23, low: 9, high: 24, density: 0.90, warp: 11 },
  brooklyn: { bearing: -29, block: [158, 96], lot: 24, low: 9, high: 27, density: 0.90, warp: 18 },
  southBrooklyn: { bearing: 40, block: [171, 100], lot: 24, low: 8, high: 23, density: 0.83, warp: 16 },
  bronx: { bearing: -8, block: [152, 100], lot: 27, low: 10, high: 29, density: 0.86, warp: 25 },
};

// [name, latitude, longitude, east/west and north/south spread, peak intensity]
export const skylines = [
  ['Financial District', 40.7092, -74.0099, 595, 495, 170],
  ['Civic Center', 40.7148, -74.0032, 370, 390, 66],
  ['Union Square', 40.7355, -73.9910, 510, 355, 49],
  ['Lower East Side', 40.7169, -73.9870, 560, 680, 46],
  ['Upper West Side', 40.7902, -73.9744, 535, 1320, 51],
  ['Upper East Side', 40.7802, -73.9517, 480, 1300, 52],
  ['Harlem', 40.8093, -73.9461, 780, 440, 46],
  ['Washington Heights', 40.8447, -73.9389, 750, 1020, 24],
  ['South Bronx', 40.8179, -73.9286, 790, 750, 37],
  ['Long Island City', 40.7476, -73.9405, 490, 530, 114],
  ['Queens waterfront', 40.7438, -73.9580, 185, 730, 77],
  ['Astoria waterfront', 40.7711, -73.9336, 385, 585, 38],
  ['Greenpoint Landing', 40.7370, -73.9616, 235, 350, 78],
  ['Williamsburg waterfront', 40.7193, -73.9656, 220, 810, 63],
  ['Downtown Brooklyn', 40.6904, -73.9849, 650, 530, 139],
  ['Jersey City', 40.7185, -74.0377, 630, 820, 138],
  ['Journal Square', 40.7325, -74.0627, 335, 430, 94],
  ['Hoboken waterfront', 40.7424, -74.0269, 230, 1020, 58],
  ['Weehawken waterfront', 40.7688, -74.0186, 265, 645, 41],
];

// A handful of silhouettes fix the location and scale of the larger clusters.
// [latitude, longitude, half width, half depth, height, style, spire height]
export const peaks = [
  [40.71274, -74.01338, 30, 30, 417, 'glass', 124], // One World Trade Center
  [40.71080, -74.01145, 23, 28, 306, 'glass'],
  [40.71035, -74.01100, 20, 21, 272, 'glass'],
  [40.71218, -74.00817, 17, 24, 224, 'stone', 17],
  [40.70690, -74.00730, 19, 16, 262, 'stone', 28],
  [40.70693, -74.00999, 18, 20, 253, 'stone', 30],
  [40.69028, -73.98195, 23, 23, 325, 'dark'], // Brooklyn Tower
  [40.68845, -73.98042, 21, 27, 219, 'glass'],
  [40.69458, -73.98521, 23, 27, 205, 'glass'],
  [40.74724, -73.94317, 22, 24, 237, 'glass'], // Skyline Tower, LIC
  [40.74747, -73.94441, 25, 26, 205, 'glass'],
  [40.75044, -73.93955, 20, 23, 189, 'glass'],
  [40.71615, -74.03412, 26, 31, 274, 'glass'], // 99 Hudson
  [40.71320, -74.03472, 30, 29, 226, 'glass'],
  [40.72186, -74.03526, 22, 28, 213, 'glass'],
  [40.73305, -74.06144, 28, 26, 206, 'glass'],
];

// [latitude, longitude, half sizes, bearing, tree cover]. Central Park has its
// own footprint and water within it.
export const parks = [
  [40.7929, -73.9811, 79, 1560, 31, 0.76], // Riverside Park
  [40.8186, -73.9610, 105, 1060, 26, 0.58],
  [40.8059, -73.9588, 72, 430, 29, 0.78], // Morningside
  [40.8052, -73.9443, 132, 157, 28, 0.66], // Marcus Garvey
  [40.8203, -73.9466, 86, 418, 21, 0.76],
  [40.8282, -73.9440, 155, 480, 20, 0.61], // Jackie Robinson
  [40.8529, -73.9386, 195, 520, 35, 0.78], // Fort Tryon
  [40.8721, -73.9262, 420, 465, 21, 0.78], // Inwood Hill
  [40.7790, -73.9437, 84, 174, 32, 0.53], // Carl Schurz
  [40.7800, -73.9280, 180, 385, -18, 0.47], // Astoria Park
  [40.7591, -73.9358, 185, 178, -23, 0.35], // Queensbridge / Ravenswood grounds
  [40.7415, -73.9574, 100, 220, 26, 0.31], // Gantry and Hunters Point
  [40.7210, -73.9525, 157, 227, 22, 0.42], // McCarren
  [40.7000, -73.9984, 70, 360, -30, 0.37], // Brooklyn Bridge Park
  [40.6720, -73.9701, 535, 1170, -14, 0.55], // Prospect Park
  [40.6548, -73.9915, 625, 910, 43, 0.51], // Green-Wood
  [40.7066, -74.0619, 157, 385, 45, 0.31], // Berry Lane / rail corridor
  [40.7186, -74.0806, 370, 590, 25, 0.46], // Lincoln Park
  [40.6929, -74.0473, 475, 1050, -35, 0.24], // Liberty State Park
  [40.7470, -73.8400, 745, 1450, 5, 0.36], // Flushing Meadows
  [40.8560, -73.8730, 1110, 1080, 27, 0.68], // Bronx Park
  [40.7812, -74.0290, 155, 705, 26, 0.68], // Palisades slope
];

// Signed distances from these corridors give broad lots and low roofs.
// [latitude, longitude, spread x/z, strength]
export const industry = [
  [40.731, -73.936, 1020, 470, 0.99], // Newtown Creek and Sunnyside rail yards
  [40.746, -73.926, 1070, 305, 0.77],
  [40.705, -73.965, 450, 660, 0.87], // Navy Yard
  [40.678, -74.007, 705, 590, 0.97], // Red Hook
  [40.657, -74.020, 590, 1180, 0.99], // Sunset Park
  [40.700, -74.062, 850, 800, 0.77], // Jersey City rail and port land
  [40.672, -74.088, 1260, 1450, 0.96], // Bayonne
  [40.805, -73.912, 780, 565, 0.79], // Bronx waterfront
  [40.777, -73.879, 1110, 565, 0.90], // airport approaches and industrial flats
];

// Suspension spans outside the playable map, with their approximate approaches.
// [start lat/lon, end lat/lon, tower fraction, deck, tower top, half deck width, colour]
export const bridges = [
  [[40.7109, -74.0008], [40.7017, -73.9920], 0.28, 42, 83, 13, [145, 129, 108]], // Brooklyn
  [[40.7127, -73.9945], [40.7019, -73.9847], 0.27, 49, 102, 14, [91, 116, 125]], // Manhattan
  [[40.7172, -73.9803], [40.7091, -73.9638], 0.26, 40, 94, 16, [118, 123, 120]], // Williamsburg
  [[40.8534, -73.9650], [40.8498, -73.9400], 0.25, 66, 185, 19, [126, 137, 136]], // George Washington
];

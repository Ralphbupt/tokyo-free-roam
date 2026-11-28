// What each tree was planted as. city.json keeps one index into this list per tree in `treeKinds`
// (tools/plant-trees.mjs decides them; src/street-furniture.js adds the squares' trees as 3, zelkova); a city
// file without the list is all 0, the ordinary park tree. KEEP THE ORDER: the indices are stored in city files.
// Each kind picks among the species of tree-geometry.js (its own model per species: zelkova, ginkgo, cherry,
// pine, camphor, plane, park) and the individual (variant) by where the tree stands.
//   species  [species id, weight] pairs
//   tone     crown brightness (1 = the species' own colour)
//   yellow   colour shift: + warmer and yellower, - deeper and bluer green
//   spread   how much brightness and colour vary from tree to tree (1 = as much as the ordinary park tree)
import { SPECIES_INDEX } from './tree-geometry.js';

const kinds = [
  // ordinary park and garden trees: Tokyo's usual mix (deciduous park trees, zelkova, cherry, camphor, ginkgo)
  { id: 'park', species: [['park', 0.4], ['zelkova', 0.2], ['cherry', 0.12], ['camphor', 0.15], ['ginkgo', 0.08], ['plane', 0.05]], tone: 1, yellow: 0, spread: 1 },
  // dark evergreen broadleaf (camphor, chinquapin, evergreen oak): the Meiji Jingu forest, the Imperial
  // Palace woods, shrine groves. Round dense crowns, a deep blue-green, a few deciduous trees among them.
  { id: 'forest', species: [['camphor', 0.8], ['park', 0.2]], tone: 0.86, yellow: -0.3, spread: 0.6 },
  // other woods: mixed, a little darker than the park trees
  { id: 'wood', species: [['camphor', 0.4], ['park', 0.4], ['zelkova', 0.2]], tone: 0.92, yellow: -0.15, spread: 0.8 },
  // street trees: all alike along one street
  { id: 'zelkova', species: [['zelkova', 1]], tone: 1, yellow: 0, spread: 0.3 },
  { id: 'ginkgo', species: [['ginkgo', 1]], tone: 1, yellow: 0.05, spread: 0.3 },
  { id: 'plane', species: [['plane', 1]], tone: 1, yellow: 0, spread: 0.3 },
  // cherry rows (Sumida Park): somei-yoshino, summer green (the blossom is a switch: trees.js setSeason)
  { id: 'cherry', species: [['cherry', 1]], tone: 1, yellow: 0, spread: 0.4 },
  // Japanese black pine on the lawns of the Kokyo Gaien
  { id: 'pine', species: [['pine', 1]], tone: 1, yellow: 0, spread: 0.35 },
];
export const TREE_KINDS = kinds.map((k) => ({ ...k, species: k.species.map(([id, w]) => [SPECIES_INDEX[id], w]) }));
export const KIND = Object.fromEntries(TREE_KINDS.map((k, i) => [k.id, i]));

import {
  NodeCategory,
  NODE_MODE_REGISTRY,
  getNodeMode,
} from './nodeInteractionRegistry';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const expectedCategories: NodeCategory[] = [
  'barbershop',
  'hair_salon',
  'basketball_court',
  'curated_bodega',
  'museum',
  'bowling_alley',
  'curated_retail',
  'established_restaurant',
  'movie_theater',
  'nightclub',
  'live_theater',
  'train_station',
];

assert(
  NODE_MODE_REGISTRY.length === expectedCategories.length,
  'Registry must include each requested city interaction category.',
);

for (const category of expectedCategories) {
  const mode = getNodeMode(category);
  assert(mode.interactions.length >= 3, `${category} needs distinct interactions.`);
  assert(
    new Set(mode.interactions.map((interaction) => interaction.id)).size ===
      mode.interactions.length,
    `${category} interaction ids must be unique.`,
  );
  assert(
    mode.interactions.every((interaction) =>
      interaction.label.length > 0 &&
      interaction.description.length > 0 &&
      interaction.evidence.length > 0),
    `${category} preview interactions need a label, description, and evidence.`,
  );
}

assert(
  getNodeMode('basketball_court').interactions.find((item) => item.id === 'watch')
    ?.eligibility === 'not-rewardable',
  'Watching basketball must not be previewed as participation-eligible.',
);
assert(
  getNodeMode('train_station').interactions.every((item) =>
    item.id !== 'journey' || item.label.includes('train')),
  'Train journey preview must remain distinct from walking.',
);

process.stdout.write('Node interaction registry tests: PASS\n');

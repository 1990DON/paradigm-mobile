export type NodeCategory =
  | 'barbershop'
  | 'hair_salon'
  | 'basketball_court'
  | 'curated_bodega'
  | 'museum'
  | 'bowling_alley'
  | 'curated_retail'
  | 'established_restaurant'
  | 'movie_theater'
  | 'nightclub'
  | 'live_theater'
  | 'train_station';

export type PreviewLifecycleStep =
  | 'START'
  | 'PARTICIPATE'
  | 'COMPLETE'
  | 'OBSERVE';

export type PreviewEligibility =
  | 'presence-candidate'
  | 'participation-candidate'
  | 'exploration-candidate'
  | 'not-rewardable';

export type NodeModeAction = {
  id: string;
  label: string;
  step: PreviewLifecycleStep;
  eligibility: PreviewEligibility;
  description: string;
  evidence: string;
};

export type NodeModeDefinition = {
  category: NodeCategory;
  label: string;
  identity: string;
  interactions: readonly NodeModeAction[];
};

export const NODE_MODE_REGISTRY: readonly NodeModeDefinition[] = [
  {
    category: 'barbershop',
    label: 'Barbershop',
    identity: 'Grooming / Community',
    interactions: [
      { id: 'arrival', label: 'Arrive', step: 'START', eligibility: 'not-rewardable', description: 'Begin a place visit; proximity alone is not a service claim.', evidence: 'Fresh location observation with accuracy and time bounds.' },
      { id: 'presence', label: 'Meaningful presence', step: 'OBSERVE', eligibility: 'presence-candidate', description: 'Record a visit without claiming a haircut or purchase.', evidence: 'Several consistent in-boundary observations; no indefinite dwell bonus.' },
      { id: 'visit', label: 'Complete visit', step: 'COMPLETE', eligibility: 'participation-candidate', description: 'A completed visit is distinct from receiving a paid service.', evidence: 'User completion plus presence; service details remain optional and private.' },
      { id: 'community', label: 'Community activity', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'Join a shop-hosted, non-purchase community activity.', evidence: 'Eligible event record and time-bounded attendance evidence.' },
    ],
  },
  {
    category: 'hair_salon',
    label: 'Hair salon',
    identity: 'Grooming / Creative Culture',
    interactions: [
      { id: 'appointment', label: 'Start appointment visit', step: 'START', eligibility: 'not-rewardable', description: 'Begin an appointment or walk-in visit without recording the service.', evidence: 'Location arrival; appointment metadata is optional and minimized.' },
      { id: 'presence', label: 'Meaningful presence', step: 'OBSERVE', eligibility: 'presence-candidate', description: 'Distinguish time at the salon from passing nearby.', evidence: 'Consistent in-boundary observations and plausible visit duration.' },
      { id: 'visit', label: 'Complete salon visit', step: 'COMPLETE', eligibility: 'participation-candidate', description: 'Record a completed salon visit; a purchase is not required.', evidence: 'User completion bound to the same visit session.' },
      { id: 'creative', label: 'Creative or community activity', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'Join a workshop, showcase, or community event.', evidence: 'Published eligible event and attendance window.' },
    ],
  },
  {
    category: 'basketball_court',
    label: 'Basketball court',
    identity: 'Athletics / Competition',
    interactions: [
      { id: 'arrival', label: 'Arrive at court', step: 'START', eligibility: 'not-rewardable', description: 'Court-side presence does not count as play.', evidence: 'Location observation alone is insufficient for participation.' },
      { id: 'watch', label: 'Watch basketball', step: 'OBSERVE', eligibility: 'not-rewardable', description: 'Keep spectating separate from active play.', evidence: 'No participation award from court-side location or dwell.' },
      { id: 'practice', label: 'Practice', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'Track a distinct practice session, including solo practice.', evidence: 'Time-bounded session and optional motion/activity corroboration.' },
      { id: 'game', label: 'Pickup game', step: 'COMPLETE', eligibility: 'participation-candidate', description: 'Record a completed game separately from practice.', evidence: 'Session plus optional peer/event confirmation; no fabricated score.' },
    ],
  },
  {
    category: 'curated_bodega',
    label: 'Curated bodega',
    identity: 'Neighborhood / Local Culture',
    interactions: [
      { id: 'discovery', label: 'Discover local place', step: 'START', eligibility: 'exploration-candidate', description: 'Discover only a reviewed, locally significant independent business.', evidence: 'Curated node eligibility and first eligible interaction.' },
      { id: 'visit', label: 'Meaningful visit', step: 'COMPLETE', eligibility: 'presence-candidate', description: 'Record a genuine visit without requiring a purchase.', evidence: 'Visit session, minimum movement/arrival plausibility, and deduplication.' },
      { id: 'familiarity', label: 'Build neighborhood familiarity', step: 'OBSERVE', eligibility: 'exploration-candidate', description: 'Recognize a pattern of legitimate visits over time.', evidence: 'Distinct-day visits with cooldowns; entrance/exit loops collapse.' },
    ],
  },
  {
    category: 'museum',
    label: 'Museum',
    identity: 'Cultural Exploration',
    interactions: [
      { id: 'arrival', label: 'Arrive at museum', step: 'START', eligibility: 'not-rewardable', description: 'Start a cultural visit, not a retail-style check-in.', evidence: 'Museum boundary arrival and session identity.' },
      { id: 'visit', label: 'Explore museum', step: 'PARTICIPATE', eligibility: 'exploration-candidate', description: 'Allow meaningful exploration time without collecting visitor photos.', evidence: 'Plausible dwell and optional gallery/exhibit selections; no sensitive tracking.' },
      { id: 'gallery', label: 'Explore another gallery', step: 'OBSERVE', eligibility: 'exploration-candidate', description: 'Different galleries count only where supported by museum data.', evidence: 'Curated gallery zones or privacy-safe user selection.' },
      { id: 'return', label: 'Return visit', step: 'COMPLETE', eligibility: 'exploration-candidate', description: 'Recognize return visits without rewarding stationary time.', evidence: 'Separate visit on a later date and cooldown.' },
    ],
  },
  {
    category: 'bowling_alley',
    label: 'Bowling alley',
    identity: 'Recreation / Competition',
    interactions: [
      { id: 'arrival', label: 'Arrive at alley', step: 'START', eligibility: 'not-rewardable', description: 'Being inside the building does not establish bowling.', evidence: 'Arrival observation only.' },
      { id: 'game', label: 'Start bowling', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'Begin a real bowling session; score automation is optional.', evidence: 'Time-bounded lane presence and user-confirmed activity; optional scorecard.' },
      { id: 'complete', label: 'Complete game', step: 'COMPLETE', eligibility: 'participation-candidate', description: 'Record completed play and optional group participation.', evidence: 'Session continuity; optional group or venue confirmation.' },
      { id: 'milestone', label: 'Activity milestone', step: 'OBSERVE', eligibility: 'participation-candidate', description: 'Milestones require real activity evidence, not invented scores.', evidence: 'Validated session metadata; score remains user-supplied unless corroborated.' },
    ],
  },
  {
    category: 'curated_retail',
    label: 'Curated retail',
    identity: 'Retail Exploration / Culture',
    interactions: [
      { id: 'explore', label: 'Explore selected store', step: 'START', eligibility: 'exploration-candidate', description: 'Only deliberately selected cultural or specialty stores qualify.', evidence: 'Reviewed node registry; ordinary chain branches are not auto-eligible.' },
      { id: 'demonstration', label: 'Join demonstration', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'A demonstration is an activity, not a purchase.', evidence: 'Eligible schedule and time-bounded presence.' },
      { id: 'workshop', label: 'Join workshop', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'Reward learning or creative participation without a sale.', evidence: 'Event registration/attendance or venue confirmation.' },
      { id: 'complete', label: 'Complete exploration', step: 'COMPLETE', eligibility: 'exploration-candidate', description: 'Record exploration separately from commercial conversion.', evidence: 'Session and interaction selection; no receipts by default.' },
    ],
  },
  {
    category: 'established_restaurant',
    label: 'Established restaurant',
    identity: 'Dining / Social Participation',
    interactions: [
      { id: 'arrival', label: 'Arrive for dining', step: 'START', eligibility: 'not-rewardable', description: 'Location arrival is not proof of dining or purchase.', evidence: 'Arrival observation only.' },
      { id: 'visit', label: 'Complete genuine visit', step: 'COMPLETE', eligibility: 'presence-candidate', description: 'Record an actual visit without receipts as the default.', evidence: 'User completion plus plausible visit observations.' },
      { id: 'discovery', label: 'Cultural discovery', step: 'OBSERVE', eligibility: 'exploration-candidate', description: 'Discover a selected independent or culturally established place.', evidence: 'Curated eligibility and a first completed visit.' },
      { id: 'social', label: 'Social participation', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'Recognize a hosted community meal or cultural activity.', evidence: 'Event attachment or privacy-preserving group confirmation.' },
    ],
  },
  {
    category: 'movie_theater',
    label: 'Movie theater',
    identity: 'Cinema / Cultural Participation',
    interactions: [
      { id: 'arrival', label: 'Arrive at theater', step: 'START', eligibility: 'not-rewardable', description: 'Arrival or lobby waiting does not establish screening attendance.', evidence: 'Venue arrival only.' },
      { id: 'screening', label: 'Attend screening', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'A screening is a claim with realistic verification limits.', evidence: 'Session duration and optional ticket/event validation; GPS cannot prove viewing.' },
      { id: 'film', label: 'Record film discovery', step: 'OBSERVE', eligibility: 'exploration-candidate', description: 'Return for different films without storing sensitive viewing history by default.', evidence: 'Optional coarse event token; film title is not required.' },
      { id: 'special', label: 'Special screening', step: 'COMPLETE', eligibility: 'participation-candidate', description: 'Treat Q&A, festival, or special events as distinct sessions.', evidence: 'Verified event schedule and bounded attendance.' },
    ],
  },
  {
    category: 'nightclub',
    label: 'Nightclub',
    identity: 'Nightlife / Social Culture',
    interactions: [
      { id: 'arrival', label: 'Arrive at venue', step: 'START', eligibility: 'not-rewardable', description: 'No alcohol, late stay, or repeat entry is incentivized.', evidence: 'One venue arrival per visit window.' },
      { id: 'event', label: 'Attend music or performance', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'Recognize an eligible performance without rewarding duration.', evidence: 'Time-bounded event schedule and optional attendance proof.' },
      { id: 'social', label: 'Social participation', step: 'OBSERVE', eligibility: 'participation-candidate', description: 'Use only voluntary, privacy-preserving event/group signals.', evidence: 'Event-level confirmation; never infer alcohol consumption.' },
      { id: 'complete', label: 'End visit', step: 'COMPLETE', eligibility: 'not-rewardable', description: 'Users can leave at any time with no penalty or lost reward.', evidence: 'User-controlled session end; no minimum-stay target.' },
    ],
  },
  {
    category: 'live_theater',
    label: 'Live theater',
    identity: 'Performance / Arts',
    interactions: [
      { id: 'arrival', label: 'Arrive at theater', step: 'START', eligibility: 'not-rewardable', description: 'Entering the lobby is not performance attendance.', evidence: 'Arrival only.' },
      { id: 'performance', label: 'Attend performance', step: 'PARTICIPATE', eligibility: 'participation-candidate', description: 'Distinguish plays, musicals, comedy, and live productions.', evidence: 'Published showtime and plausible session window.' },
      { id: 'event', label: 'Join post-show or arts event', step: 'OBSERVE', eligibility: 'participation-candidate', description: 'Recognize eligible talkbacks or community events.', evidence: 'Verified event attachment and bounded attendance.' },
      { id: 'return', label: 'Return for a production', step: 'COMPLETE', eligibility: 'exploration-candidate', description: 'Different productions can be discovery; duplicate claims are deduplicated.', evidence: 'Separate showtime/event identity and cooldown.' },
    ],
  },
  {
    category: 'train_station',
    label: 'Train station',
    identity: 'Transit / Urban Traversal',
    interactions: [
      { id: 'journey', label: 'Start train journey', step: 'START', eligibility: 'not-rewardable', description: 'Choose an origin station and create a transit session, never a walking session.', evidence: 'Station ID, timestamp, and observed/inferred/claimed provenance.' },
      { id: 'transfer', label: 'Record transfer', step: 'OBSERVE', eligibility: 'participation-candidate', description: 'Represent transfers as route legs; do not score inferred station walks.', evidence: 'Station graph, bounded transfer interval, route plausibility.' },
      { id: 'destination', label: 'Confirm destination', step: 'COMPLETE', eligibility: 'participation-candidate', description: 'End the journey at a configured destination station.', evidence: 'Destination observation or explicitly unverified user claim; deduplicate trip signature.' },
      { id: 'discovery', label: 'Discover route or neighborhood', step: 'PARTICIPATE', eligibility: 'exploration-candidate', description: 'Recognize a genuinely new route or destination without encouraging extra travel.', evidence: 'Validated station graph and prior-history comparison.' },
    ],
  },
] as const;

export function getNodeMode(category: NodeCategory): NodeModeDefinition {
  const definition = NODE_MODE_REGISTRY.find((item) => item.category === category);
  if (!definition) throw new Error(`Unknown node mode category: ${category}`);
  return definition;
}

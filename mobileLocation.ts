import * as Location from 'expo-location';

export type DeviceLocationObservation = {
  latitude: number;
  longitude: number;
  observedAt: number;
  accuracyMeters: number | null;
  provenance: 'expo-foreground-location';
};

export function isValidDeviceLocation(
  observation: DeviceLocationObservation,
): boolean {
  return (
    Number.isFinite(observation.latitude) &&
    observation.latitude >= -90 &&
    observation.latitude <= 90 &&
    Number.isFinite(observation.longitude) &&
    observation.longitude >= -180 &&
    observation.longitude <= 180 &&
    Number.isFinite(observation.observedAt) &&
    observation.observedAt >= 0 &&
    (observation.accuracyMeters === null ||
      (Number.isFinite(observation.accuracyMeters) &&
        observation.accuracyMeters >= 0))
  );
}

export function haversineDistanceMeters(
  first: DeviceLocationObservation,
  second: DeviceLocationObservation,
): number {
  const earthRadiusMeters = 6371000;
  const latitude1 = first.latitude * Math.PI / 180;
  const latitude2 = second.latitude * Math.PI / 180;
  const latitudeDelta = (second.latitude - first.latitude) * Math.PI / 180;
  const longitudeDelta = (second.longitude - first.longitude) * Math.PI / 180;
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(latitude1) * Math.cos(latitude2) *
      Math.sin(longitudeDelta / 2) ** 2;
  return earthRadiusMeters * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function deriveObservedWalkingDistance(
  observations: readonly DeviceLocationObservation[],
): number | null {
  if (observations.length < 2) return null;
  let total = 0;
  for (let index = 1; index < observations.length; index += 1) {
    const previous = observations[index - 1];
    const current = observations[index];
    if (!isValidDeviceLocation(previous) || !isValidDeviceLocation(current)) {
      return null;
    }
    if (current.observedAt < previous.observedAt) return null;
    total += haversineDistanceMeters(previous, current);
  }
  return Number.isFinite(total) && total >= 0 ? total : null;
}

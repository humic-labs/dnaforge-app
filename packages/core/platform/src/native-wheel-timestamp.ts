export function sameNativeWheelInstant(timestamp: number, wallClock: number): boolean {
  const packetLead = timestamp - wallClock;
  return packetLead >= -0.5 && packetLead <= 1.5;
}

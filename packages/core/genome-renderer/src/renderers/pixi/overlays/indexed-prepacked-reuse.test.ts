import { describe, expect, it } from 'vitest';
import {
  findReusablePrepackedSamePacketResident,
  isIdempotentPrepackedSceneLoad,
} from './indexed-prepacked-reuse';

const lease = {
  packetPayloadSha256: 'pkt',
  sourceFingerprint: 'src',
  interactionPayloadSha256: 'ix',
  coverageStartBp: 0,
  coverageEndBp: 100,
  handoffStartBp: 0,
  handoffEndBp: 50,
  empty: false,
};

describe('prepacked scene reuse', () => {
  it('treats the same object identity or the same viewport-detail lease as already loaded', () => {
    const input = { ownerKey: 'a' };
    expect(
      isIdempotentPrepackedSceneLoad({
        existing: { sourceInput: input, input, viewportDetail: lease },
        nextInput: input,
        nextViewportDetail: lease,
      })
    ).toBe(true);
    expect(
      isIdempotentPrepackedSceneLoad({
        existing: { sourceInput: {}, input: {}, viewportDetail: lease },
        nextInput: { ownerKey: 'b' },
        nextViewportDetail: { ...lease },
      })
    ).toBe(true);
    expect(
      isIdempotentPrepackedSceneLoad({
        existing: { sourceInput: {}, input: {}, viewportDetail: lease },
        nextInput: { ownerKey: 'b' },
        nextViewportDetail: { ...lease, packetPayloadSha256: 'other' },
      })
    ).toBe(false);
  });

  it('reuses a hidden resident with the same packet bytes, never a presenting one', () => {
    const hidden = {
      input: { viewportDetail: { packetPayloadSha256: 'pkt' } },
      layer: { isPresenting: false },
    };
    const presenting = {
      input: { viewportDetail: { packetPayloadSha256: 'pkt' } },
      layer: { isPresenting: true },
    };
    expect(
      findReusablePrepackedSamePacketResident({
        packetPayloadSha256: 'pkt',
        candidates: [presenting, hidden],
      })
    ).toBe(hidden);
    expect(
      findReusablePrepackedSamePacketResident({
        packetPayloadSha256: null,
        candidates: [hidden],
      })
    ).toBeNull();
    expect(
      findReusablePrepackedSamePacketResident({
        packetPayloadSha256: 'pkt',
        candidates: [hidden],
        excludedCandidate: hidden,
      })
    ).toBeNull();
  });
});

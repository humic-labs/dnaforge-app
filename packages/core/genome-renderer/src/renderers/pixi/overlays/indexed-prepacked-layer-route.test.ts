import { describe, expect, it } from 'vitest';
import {
  prepackedLayerConstructionRoute,
  shouldRejectIncompatibleActiveOwner,
} from './indexed-prepacked-layer-route';

describe('prepacked layer construction route', () => {
  it('prefers trusted v4, then a detail packet, then the legacy compiler', () => {
    expect(
      prepackedLayerConstructionRoute({
        trustedV4Admission: true,
        trustedDetailPacketAdmission: true,
      })
    ).toBe('v4');
    expect(
      prepackedLayerConstructionRoute({
        trustedV4Admission: false,
        trustedDetailPacketAdmission: true,
      })
    ).toBe('detail-packet');
    expect(
      prepackedLayerConstructionRoute({
        trustedV4Admission: false,
        trustedDetailPacketAdmission: false,
      })
    ).toBe('legacy');
  });

  it('rejects only when preserving an active owner whose bank is incompatible', () => {
    expect(
      shouldRejectIncompatibleActiveOwner({
        preserveActiveOwner: true,
        existingIsActiveLayer: true,
        bankCompatible: false,
      })
    ).toBe(true);
    expect(
      shouldRejectIncompatibleActiveOwner({
        preserveActiveOwner: true,
        existingIsActiveLayer: false,
        bankCompatible: false,
      })
    ).toBe(false);
    expect(
      shouldRejectIncompatibleActiveOwner({
        preserveActiveOwner: false,
        existingIsActiveLayer: true,
        bankCompatible: false,
      })
    ).toBe(false);
  });
});

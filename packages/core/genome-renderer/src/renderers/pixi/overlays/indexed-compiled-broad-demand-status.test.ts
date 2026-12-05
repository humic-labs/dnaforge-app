import { describe, expect, it } from 'vitest';
import { compiledBroadDemandEarlyStatus } from './indexed-compiled-broad-demand-status';

const ready = {
  hasManifest: true,
  hasPresenter: true,
  provenanceCurrent: true,
  policyValid: true,
  hasCamera: true,
};

describe('compiledBroadDemandEarlyStatus', () => {
  it('returns not-loaded before rejected, and camera-required only after a valid policy', () => {
    expect(compiledBroadDemandEarlyStatus({ ...ready, hasManifest: false })).toEqual({
      status: 'not-loaded',
    });
    expect(compiledBroadDemandEarlyStatus({ ...ready, hasPresenter: false })).toEqual({
      status: 'not-loaded',
    });
    expect(compiledBroadDemandEarlyStatus({ ...ready, provenanceCurrent: false })).toEqual({
      status: 'rejected',
      withPolicy: false,
    });
    expect(compiledBroadDemandEarlyStatus({ ...ready, policyValid: false })).toEqual({
      status: 'rejected',
      withPolicy: true,
    });
    expect(compiledBroadDemandEarlyStatus({ ...ready, hasCamera: false })).toEqual({
      status: 'camera-required',
    });
    expect(compiledBroadDemandEarlyStatus(ready)).toBeNull();
  });
});

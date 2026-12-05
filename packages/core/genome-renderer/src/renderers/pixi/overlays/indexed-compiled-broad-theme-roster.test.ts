import { describe, expect, it } from 'vitest';
import { selectCompiledBroadThemeOwner } from './indexed-compiled-broad-theme-roster';

describe('selectCompiledBroadThemeOwner', () => {
  it('prefers a candidate, then a current owner, once any owner names a theme', () => {
    const light: { provenance: { themeMode?: 'light' | 'dark' } } = {
      provenance: { themeMode: 'light' },
    };
    const dark: { provenance: { themeMode?: 'light' | 'dark' } } = {
      provenance: { themeMode: 'dark' },
    };
    const unthemed: { provenance: { themeMode?: 'light' | 'dark' } } = {
      provenance: { themeMode: undefined },
    };
    expect(
      selectCompiledBroadThemeOwner({
        requestedThemeMode: 'light',
        rosterHasExplicitThemeAuthority: true,
        currentOwner: dark,
        registeredCandidateOwner: light,
      })
    ).toEqual({
      currentOwner: dark,
      candidateOwner: light,
      owner: light,
    });
    expect(
      selectCompiledBroadThemeOwner({
        requestedThemeMode: 'light',
        rosterHasExplicitThemeAuthority: true,
        currentOwner: light,
        registeredCandidateOwner: dark,
      })
    ).toEqual({
      currentOwner: light,
      candidateOwner: null,
      owner: light,
    });
    expect(
      selectCompiledBroadThemeOwner({
        requestedThemeMode: 'light',
        rosterHasExplicitThemeAuthority: false,
        currentOwner: unthemed,
        registeredCandidateOwner: null,
      })
    ).toEqual({
      currentOwner: unthemed,
      candidateOwner: null,
      owner: unthemed,
    });
  });
});

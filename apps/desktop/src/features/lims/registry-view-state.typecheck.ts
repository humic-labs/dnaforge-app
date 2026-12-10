import type { RegistryViewState } from './registry-view-state';

type IsNever<T> = [T] extends [never] ? true : false;
type Closed = Extract<RegistryViewState, { phase: 'compact' | 'closing' }>;
type Linked = Extract<RegistryViewState['selection'], { kind: 'linked' }>;

void (true satisfies IsNever<Extract<Closed['selection'], Linked>>);
void (true satisfies IsNever<Extract<Linked['preview'], null | undefined>>);

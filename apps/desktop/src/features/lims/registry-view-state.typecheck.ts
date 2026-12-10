import type { RegistryViewState } from './registry-view-state';

type ExpectNever<T extends never> = T;
type Closed = Extract<RegistryViewState, { phase: 'compact' | 'closing' }>;
type Linked = Extract<RegistryViewState['selection'], { kind: 'linked' }>;

type ClosedWithLinkedRecord = ExpectNever<Extract<Closed['selection'], Linked>>;
type LinkedWithoutPreview = ExpectNever<Extract<Linked['preview'], null | undefined>>;

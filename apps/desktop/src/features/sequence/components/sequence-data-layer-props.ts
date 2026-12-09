import type { SupplementalLinearTrack } from '@waypoint/genome-renderer';
import type { SequenceDataLayerTrackControls } from '../data-layers/useSequenceDataLayers';
import type { DifferentialSignalTrackControls } from '../differential-signal-controls';

export interface SequenceDataLayerProjectionProps {
  dataLayerTracks?: readonly SupplementalLinearTrack[];
  dataLayerControls?: SequenceDataLayerTrackControls;
  differentialSignalControls?: DifferentialSignalTrackControls;
  annotationColorsByIdentity?: ReadonlyMap<string, string>;
  missingAnnotationColor?: string;
}

export interface SequenceWheelBridge {
  nativeWheelMetadata: boolean;
  lookupPrecision(wallClock: number): Promise<boolean | null>;
  onWheelMetadata(handler: (packet: NativeWheelMetadata) => void): () => void;
}

export interface NativeWheelMetadata {
  precise: boolean;
  phase: number;
  momentumPhase: number;
  ordinal: number;
  timestamp: number;
}

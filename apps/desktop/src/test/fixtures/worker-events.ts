import { getEventListeners } from 'node:events';

type WorkerEvents<Response> = {
  message: MessageEvent<Response>;
  error: Event;
  messageerror: Event;
};

export class WorkerEventTarget<Response> {
  protected readonly events = new EventTarget();

  addEventListener<T extends keyof WorkerEvents<Response>>(
    type: T,
    listener: (event: WorkerEvents<Response>[T]) => void
  ): void {
    this.events.addEventListener(type, listener as EventListener);
  }

  removeEventListener<T extends keyof WorkerEvents<Response>>(
    type: T,
    listener: (event: WorkerEvents<Response>[T]) => void
  ): void {
    this.events.removeEventListener(type, listener as EventListener);
  }

  listenerCount(): number {
    return ['message', 'error', 'messageerror'].reduce(
      (total, type) => total + getEventListeners(this.events, type).length,
      0
    );
  }
}

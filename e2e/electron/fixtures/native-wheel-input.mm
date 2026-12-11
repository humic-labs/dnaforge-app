#import <AppKit/AppKit.h>
#include <node_api.h>
#include <cstdint>
#include <cstring>
#include <cstdio>

struct PendingWheelReceipt {
  id monitor;
  dispatch_semaphore_t signal;
  dispatch_time_t deadline;
  int64_t packet;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
  bool delivered = false;
};

static napi_value WaitForAppKitDelivery(napi_env env, id monitor, dispatch_semaphore_t signal,
                                        int64_t packet) {
  auto *receipt = new PendingWheelReceipt{
      monitor, signal, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), packet};
  napi_value name, promise;
  auto wait = [](napi_env, void *data) {
    auto *receipt = static_cast<PendingWheelReceipt *>(data);
    receipt->delivered = dispatch_semaphore_wait(receipt->signal, receipt->deadline) == 0;
  };
  auto finish = [](napi_env env, napi_status status, void *data) {
    auto *receipt = static_cast<PendingWheelReceipt *>(data);
    [NSEvent removeMonitor:receipt->monitor];
    napi_value value;
    if (status == napi_ok && receipt->delivered) {
      napi_get_undefined(env, &value);
      napi_resolve_deferred(env, receipt->deferred, value);
    } else {
      char message[160];
      std::snprintf(message, sizeof(message), "AppKit did not route posted wheel packet %lld within 1s",
                    (long long)receipt->packet);
      napi_value reason;
      napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &reason);
      napi_create_error(env, nullptr, reason, &value);
      napi_reject_deferred(env, receipt->deferred, value);
    }
    napi_delete_async_work(env, receipt->work);
    delete receipt;
  };
  if (napi_create_promise(env, &receipt->deferred, &promise) != napi_ok ||
      napi_create_string_utf8(env, "AppKit wheel receipt", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_async_work(env, nullptr, name, wait, finish, receipt, &receipt->work) != napi_ok ||
      napi_queue_async_work(env, receipt->work) != napi_ok) {
    if (receipt->work) napi_delete_async_work(env, receipt->work);
    delete receipt;
    napi_throw_error(env, nullptr, "Could not wait for AppKit wheel delivery");
    return nullptr;
  }
  return promise;
}

static napi_value Dispatch(napi_env env, napi_callback_info info) {
  napi_value args[9];
  size_t argc = 9;
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc != 8 && argc != 9) {
    napi_throw_type_error(
        env, nullptr,
        "Expected native handle, x, y, [deltaX,] deltaY, phase, momentum, modifiers, precise");
    return nullptr;
  }
  void *data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, args[0], &data, &length) != napi_ok || length != sizeof(void *)) {
    napi_throw_type_error(env, nullptr, "Expected an Electron native window handle buffer");
    return nullptr;
  }
  double values[8] = {0};
  const size_t numericCount = argc - 1;
  for (size_t i = 0; i < numericCount; i++) {
    if (napi_get_value_double(env, args[i + 1], &values[i]) != napi_ok) {
      napi_throw_type_error(env, nullptr, "Expected numeric wheel fields");
      return nullptr;
    }
  }
  const double x = values[0];
  const double y = values[1];
  const double deltaX = argc == 9 ? values[2] : 0;
  const double deltaY = argc == 9 ? values[3] : values[2];
  const NSEventPhase phase = (NSEventPhase)(int64_t)(argc == 9 ? values[4] : values[3]);
  const int64_t momentumRaw = (int64_t)(argc == 9 ? values[5] : values[4]);
  const uint64_t modifiers = (uint64_t)(argc == 9 ? values[6] : values[5]);
  const BOOL precise = (argc == 9 ? values[7] : values[6]) != 0;

  void *pointer = nullptr;
  std::memcpy(&pointer, data, sizeof(pointer));
  NSView *view = (__bridge NSView *)pointer;
  if (!view.window) {
    napi_throw_error(env, nullptr, "Missing target window");
    return nullptr;
  }
  if (![NSThread isMainThread] || !NSApp) {
    napi_throw_error(env, nullptr,
                     !NSApp ? "No NSApplication in native input process"
                            : "Native input is not on AppKit's main thread");
    return nullptr;
  }
  NSWindow *window = view.window;
  NSPoint point = NSMakePoint(x, view.isFlipped ? y : view.bounds.size.height - y);
  point = [view convertPoint:point toView:nil];

  static int64_t nextPacket = 0x444E413033370000;
  const int64_t packet = ++nextPacket;

  NSEvent *seed = [NSEvent mouseEventWithType:NSEventTypeMouseMoved
                                     location:point
                                modifierFlags:(NSEventModifierFlags)modifiers
                                    timestamp:NSProcessInfo.processInfo.systemUptime
                                 windowNumber:window.windowNumber
                                      context:nil
                                  eventNumber:1
                                   clickCount:0
                                     pressure:0];
  if (seed.window != window || !NSEqualPoints(seed.locationInWindow, point)) {
    napi_throw_error(env, nullptr,
                     "AppKit mouse factory did not retain the requested window point");
    return nullptr;
  }
  CGEventRef cg = CGEventCreateCopy(seed.CGEvent);
  CGEventSetType(cg, kCGEventScrollWheel);
  CGEventRef deltas = CGEventCreateScrollWheelEvent(
      nullptr, precise ? kCGScrollEventUnitPixel : kCGScrollEventUnitLine, 2,
      (int32_t)-deltaY, (int32_t)-deltaX);
  CGEventSetIntegerValueField(deltas, kCGScrollWheelEventIsContinuous, precise ? 1 : 0);
  const CGEventField deltaFields[] = {
      kCGScrollWheelEventDeltaAxis1,        kCGScrollWheelEventDeltaAxis2,
      kCGScrollWheelEventDeltaAxis3,        kCGScrollWheelEventFixedPtDeltaAxis1,
      kCGScrollWheelEventFixedPtDeltaAxis2, kCGScrollWheelEventFixedPtDeltaAxis3,
      kCGScrollWheelEventPointDeltaAxis1,   kCGScrollWheelEventPointDeltaAxis2,
      kCGScrollWheelEventPointDeltaAxis3,
  };
  for (CGEventField field : deltaFields) {
    CGEventSetIntegerValueField(cg, field, CGEventGetIntegerValueField(deltas, field));
  }
  CFRelease(deltas);
  CGEventSetTimestamp(cg, (CGEventTimestamp)(NSProcessInfo.processInfo.systemUptime * 1e9));
  CGEventSetIntegerValueField(cg, kCGScrollWheelEventIsContinuous, precise ? 1 : 0);

  int64_t cgPhase = 0;
  if (phase & NSEventPhaseBegan) cgPhase |= kCGScrollPhaseBegan;
  if (phase & NSEventPhaseChanged) cgPhase |= kCGScrollPhaseChanged;
  if (phase & NSEventPhaseEnded) cgPhase |= kCGScrollPhaseEnded;
  if (phase & NSEventPhaseCancelled) cgPhase |= kCGScrollPhaseCancelled;
  if (phase & NSEventPhaseMayBegin) cgPhase |= kCGScrollPhaseMayBegin;
  CGEventSetIntegerValueField(cg, kCGScrollWheelEventScrollPhase, cgPhase);
  CGEventSetIntegerValueField(cg, kCGScrollWheelEventMomentumPhase, momentumRaw);
  CGEventSetFlags(cg, (CGEventFlags)modifiers);
  CGEventSetIntegerValueField(cg, kCGEventSourceUserData, packet);

  NSEvent *event = [NSEvent eventWithCGEvent:cg];
  CFRelease(cg);

  const NSEventPhase expectedMomentum = momentumRaw == 2   ? NSEventPhaseChanged
                                        : momentumRaw == 3 ? NSEventPhaseEnded
                                                           : (NSEventPhase)momentumRaw;
  const CGFloat expectedScrollingDeltaY = -(int32_t)deltaY;
  const CGFloat expectedScrollingDeltaX = -(int32_t)deltaX;
  if (event.type != NSEventTypeScrollWheel || event.window != window ||
      event.windowNumber != window.windowNumber || event.phase != phase ||
      event.momentumPhase != expectedMomentum || event.hasPreciseScrollingDeltas != precise ||
      event.scrollingDeltaY != expectedScrollingDeltaY ||
      event.scrollingDeltaX != expectedScrollingDeltaX ||
      event.modifierFlags != (NSEventModifierFlags)modifiers) {
    char message[1024];
    std::snprintf(
        message, sizeof(message),
        "AppKit packet mismatch: type=%lu phase=%lu/%lu momentum=%lu/%lu precise=%d/%d "
        "scroll=(%.2f,%.2f)/(%.2f,%.2f) mods=0x%llx/0x%llx",
        (unsigned long)event.type, (unsigned long)event.phase, (unsigned long)phase,
        (unsigned long)event.momentumPhase, (unsigned long)expectedMomentum,
        (int)event.hasPreciseScrollingDeltas, (int)precise, event.scrollingDeltaX,
        event.scrollingDeltaY, expectedScrollingDeltaX, expectedScrollingDeltaY,
        (unsigned long long)event.modifierFlags, (unsigned long long)modifiers);
    napi_throw_error(env, nullptr, message);
    return nullptr;
  }

  const BOOL ignoresMouseEvents = window.ignoresMouseEvents;
  BOOL (^isPostedPacket)(NSEvent *) = ^BOOL(NSEvent *candidate) {
    return candidate && candidate.window == window &&
           (candidate == event ||
            CGEventGetIntegerValueField(candidate.CGEvent, kCGEventSourceUserData) == packet);
  };
  __block BOOL routed = NO;
  __block dispatch_semaphore_t delayed = nil;
  id receipt = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel
                                                    handler:^NSEvent *(NSEvent *observed) {
    if (isPostedPacket(observed) && !routed) {
      routed = YES;
      if (delayed) dispatch_semaphore_signal(delayed);
    }
    return observed;
  }];
  window.ignoresMouseEvents = NO;
  @try {
    [NSApp postEvent:event atStart:YES];
    NSEvent *queued = [NSApp nextEventMatchingMask:NSEventMaskScrollWheel
                                         untilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]
                                            inMode:NSDefaultRunLoopMode
                                           dequeue:YES];
    if (!queued && !routed) {
      delayed = dispatch_semaphore_create(0);
      napi_value promise = WaitForAppKitDelivery(env, receipt, delayed, packet);
      if (promise) receipt = nil;
      return promise;
    }
    const int64_t queuedPacket =
        queued ? CGEventGetIntegerValueField(queued.CGEvent, kCGEventSourceUserData) : 0;
    if (isPostedPacket(queued)) {
      if (!routed) [NSApp sendEvent:queued];
    } else if (queued) {
      [NSApp postEvent:queued atStart:YES];
    }
    if (!routed) {
      char message[256];
      std::snprintf(message, sizeof(message),
                    "AppKit did not route wheel packet %lld for window %ld, phase %lu, "
                    "momentum %lu (received=%d, tag=%lld, window=%ld, phase=%lu)",
                    (long long)packet, (long)window.windowNumber, (unsigned long)phase,
                    (unsigned long)momentumRaw, queued != nil, (long long)queuedPacket,
                    (long)queued.windowNumber, (unsigned long)queued.phase);
      napi_throw_error(env, nullptr, message);
      return nullptr;
    }
  } @finally {
    if (receipt) [NSEvent removeMonitor:receipt];
    window.ignoresMouseEvents = ignoresMouseEvents;
  }

  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value fn;
  napi_create_function(env, "dispatch", NAPI_AUTO_LENGTH, Dispatch, nullptr, &fn);
  napi_set_named_property(env, exports, "dispatch", fn);
  return exports;
}
NAPI_MODULE(native_wheel_input, Init)

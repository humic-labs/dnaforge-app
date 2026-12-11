#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

static void fail(NSString *message) {
  fprintf(stderr, "%s\n", message.UTF8String);
  exit(1);
}

@interface WindowRecorder : NSObject <SCRecordingOutputDelegate, SCStreamDelegate>
@property(nonatomic, strong) SCStream *stream;
@property(nonatomic, strong) SCRecordingOutput *output;
@end

@implementation WindowRecorder
- (void)recordingOutputDidStartRecording:(SCRecordingOutput *)output {
  puts("recording");
  fflush(stdout);
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    char byte;
    (void)read(STDIN_FILENO, &byte, 1);
    [self.stream stopCaptureWithCompletionHandler:^(NSError *error) {
      if (error) fail(error.localizedDescription);
    }];
  });
}
- (void)recordingOutput:(SCRecordingOutput *)output didFailWithError:(NSError *)error {
  fail(error.localizedDescription);
}
- (void)recordingOutputDidFinishRecording:(SCRecordingOutput *)output {
  exit(0);
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  fail(error.localizedDescription);
}
@end

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc != 3) fail(@"Expected a window ID and a movie path.");
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    if (!CGPreflightScreenCaptureAccess()) fail(@"Screen recording permission is unavailable.");
    const CGWindowID target = (CGWindowID)strtoul(argv[1], NULL, 10);
    NSURL *destination = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[2]]];
    WindowRecorder *recorder = [WindowRecorder new];
    [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:YES
      completionHandler:^(SCShareableContent *content, NSError *error) {
        if (error) fail(error.localizedDescription);
        SCWindow *selected = nil;
        for (SCWindow *window in content.windows) {
          if (target == window.windowID) { selected = window; break; }
        }
        if (!selected) fail(@"The requested Electron window is unavailable for capture.");
        SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:selected];
        SCStreamConfiguration *config = [SCStreamConfiguration new];
        config.width = MAX(2, (NSInteger)ceil(filter.contentRect.size.width * filter.pointPixelScale / 2) * 2);
        config.height = MAX(2, (NSInteger)ceil(filter.contentRect.size.height * filter.pointPixelScale / 2) * 2);
        config.minimumFrameInterval = CMTimeMake(1, 60);
        config.capturesAudio = NO;
        config.showsCursor = NO;
        config.ignoreShadowsSingleWindow = YES;
        recorder.stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:recorder];
        SCRecordingOutputConfiguration *recording = [SCRecordingOutputConfiguration new];
        recording.outputURL = destination;
        recording.outputFileType = AVFileTypeQuickTimeMovie;
        recorder.output = [[SCRecordingOutput alloc] initWithConfiguration:recording delegate:recorder];
        NSError *setupError = nil;
        if (![recorder.stream addRecordingOutput:recorder.output error:&setupError])
          fail(setupError.localizedDescription);
        [recorder.stream startCaptureWithCompletionHandler:^(NSError *startError) {
          if (startError) fail(startError.localizedDescription);
        }];
      }];
    [NSApp run];
  }
}

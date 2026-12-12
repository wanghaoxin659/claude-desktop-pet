// 屏幕截图 + OCR + 输入/点击，走原生 API，继承本 App 的屏幕录制/辅助功能授权
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Vision/Vision.h>
#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <dlfcn.h>
#include <node_api.h>
#include <string>
#include <vector>

struct OcrItem {
  std::string text;
  double x, y, w, h, confidence;
};

// 异步回调的结果容器。
//
// 为什么不能用 __block 变量：
//   回调触发后，系统会立刻释放那个 block，__block 变量的 byref 存储随之释放；
//   主线程从信号量醒来后还在读它 → use-after-free → objc_msgSend 收到野指针
//   → SIGSEGV，表现为「桌宠突然消失」。这是竞态，所以只是偶发。
//   （崩溃报告：Claude Desktop Pet-*.ips，EXC_BAD_ACCESS / screen.node Ocr）
//
// 换成这个容器后：主线程持有强引用，回调只往里写，生命周期交给 ARC 管，
// 谁最后放手谁释放，不会出现悬垂指针。
@interface PetAsyncBox : NSObject {
  CGImageRef _image;
}
@property (strong) id content;
@property (strong) NSError *error;
- (void)setImage:(CGImageRef)image;
- (CGImageRef)image;
- (void)clearImage;
@end

@implementation PetAsyncBox
- (void)setImage:(CGImageRef)image {
  if (_image) CGImageRelease(_image);
  _image = image ? CGImageRetain(image) : NULL;
}
- (CGImageRef)image { return _image; }
- (void)clearImage {
  if (_image) { CGImageRelease(_image); _image = NULL; }
}
- (void)dealloc {
  if (_image) CGImageRelease(_image);
}
@end

static CGRect mainBounds() {
  return CGDisplayBounds(CGMainDisplayID());
}

static NSString *jsonEscape(NSString *s);

// 对一张图做 OCR，坐标换算成屏幕绝对坐标（frame 为图片对应的屏幕矩形）
static NSString *ocrJson(CGImageRef image, CGRect frame, NSString *query) {
  VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
  request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
  request.usesLanguageCorrection = YES;
  if (@available(macOS 11.0, *)) {
    request.recognitionLanguages = @[@"zh-Hans", @"en-US"];
  }

  VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
  NSError *error = nil;
  [handler performRequests:@[request] error:&error];
  if (error) return nil;

  NSMutableArray *items = [NSMutableArray array];
  for (VNRecognizedTextObservation *obs in request.results) {
    VNRecognizedText *candidate = [[obs topCandidates:1] firstObject];
    if (!candidate || candidate.string.length == 0) continue;
    if (query.length > 0 && [candidate.string rangeOfString:query options:NSCaseInsensitiveSearch].location == NSNotFound) continue;
    CGRect bb = obs.boundingBox;
    CGFloat rx = bb.origin.x * frame.size.width;
    CGFloat rw = bb.size.width * frame.size.width;
    CGFloat rh = bb.size.height * frame.size.height;
    CGFloat ry = (1.0 - bb.origin.y - bb.size.height) * frame.size.height;
    [items addObject:@{
      @"text": candidate.string,
      @"confidence": @(candidate.confidence),
      @"x": @(frame.origin.x + rx), @"y": @(frame.origin.y + ry),
      @"width": @(rw), @"height": @(rh),
    }];
  }

  NSMutableString *json = [NSMutableString stringWithString:@"{\"bounds\":{\"x\":"];
  [json appendFormat:@"%.1f,\"y\":%.1f,\"width\":%.1f,\"height\":%.1f},\"items\":[",
    frame.origin.x, frame.origin.y, frame.size.width, frame.size.height];
  for (NSUInteger i = 0; i < items.count; i++) {
    NSDictionary *it = items[i];
    if (i > 0) [json appendString:@","];
    [json appendFormat:@"{\"text\":\"%@\",\"confidence\":%.3f,\"x\":%.1f,\"y\":%.1f,\"width\":%.1f,\"height\":%.1f}",
      jsonEscape(it[@"text"]), [it[@"confidence"] doubleValue], [it[@"x"] doubleValue], [it[@"y"] doubleValue], [it[@"width"] doubleValue], [it[@"height"] doubleValue]];
  }
  [json appendString:@"]}"];
  return json;
}

static NSString *jsonEscape(NSString *s) {
  NSMutableString *out = [NSMutableString stringWithCapacity:s.length + 8];
  for (NSUInteger i = 0; i < s.length; i++) {
    unichar c = [s characterAtIndex:i];
    switch (c) {
      case '"': [out appendString:@"\\\""]; break;
      case '\\': [out appendString:@"\\\\"]; break;
      case '\n': [out appendString:@"\\n"]; break;
      case '\r': [out appendString:@"\\r"]; break;
      default: [out appendFormat:@"%C", c];
    }
  }
  return out;
}

static napi_value Ocr(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    NSString *query = nil;
    if (argc > 0) {
      size_t n = 0;
      napi_get_value_string_utf8(env, argv[0], nullptr, 0, &n);
      if (n > 0) {
        char *buf = (char *)calloc(1, n + 1);
        napi_get_value_string_utf8(env, argv[0], buf, n + 1, nullptr);
        query = [NSString stringWithUTF8String:buf];
        free(buf);
      }
    }

    if (!CGPreflightScreenCaptureAccess()) {
      napi_throw_error(env, nullptr, "no_screen_capture_permission");
      return nullptr;
    }

    PetAsyncBox *shareBox = [PetAsyncBox new];
    // 刚切换应用/显示器刚唤醒时，第一次枚举可能拿到空列表，重试几次
    for (int attempt = 0; attempt < 6; attempt++) {
      dispatch_semaphore_t shareSem = dispatch_semaphore_create(0);
      [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent * _Nullable c, NSError * _Nullable e) {
        shareBox.content = c;
        shareBox.error = e;
        dispatch_semaphore_signal(shareSem);
      }];
      dispatch_semaphore_wait(shareSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC)));
      if ([(SCShareableContent *)shareBox.content displays].count > 0) break;
      shareBox.error = nil;
      usleep(400 * 1000);
    }
    SCShareableContent *content = (SCShareableContent *)shareBox.content;
    NSError *shareError = shareBox.error;
    if (shareError || !content.displays.count) {
      napi_throw_error(env, nullptr, shareError ? [[shareError localizedDescription] UTF8String] : "no_displays");
      return nullptr;
    }

    SCDisplay *display = nil;
    for (SCDisplay *d in content.displays) {
      if (d.displayID == CGMainDisplayID()) { display = d; break; }
    }
    if (!display) display = content.displays.firstObject;

    CGRect bounds = CGDisplayBounds(display.displayID);
    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
    SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
    config.showsCursor = NO;
    config.pixelFormat = kCVPixelFormatType_32BGRA;
    config.width = (NSUInteger)display.width;
    config.height = (NSUInteger)display.height;

    PetAsyncBox *capBox = [PetAsyncBox new];
    dispatch_semaphore_t captureSem = dispatch_semaphore_create(0);
    [SCScreenshotManager captureImageWithFilter:filter configuration:config
        completionHandler:^(CGImageRef _Nullable img, NSError * _Nullable e) {
          if (img) [capBox setImage:img];
          capBox.error = e;
          dispatch_semaphore_signal(captureSem);
        }];
    dispatch_semaphore_wait(captureSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC)));
    CGImageRef image = [capBox image];
    if (!image) {
      NSError *captureError = capBox.error;
      napi_throw_error(env, nullptr, captureError ? [[captureError localizedDescription] UTF8String] : "capture_failed");
      return nullptr;
    }

    CGFloat imgW = CGImageGetWidth(image);
    CGFloat imgH = CGImageGetHeight(image);
    CGFloat scaleX = bounds.size.width > 0 ? imgW / bounds.size.width : 1.0;
    CGFloat scaleY = bounds.size.height > 0 ? imgH / bounds.size.height : 1.0;

    VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
    request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    request.usesLanguageCorrection = YES;
    if (@available(macOS 11.0, *)) {
      // 简体中文优先，其次英文
      request.recognitionLanguages = @[@"zh-Hans", @"en-US"];
    }

    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
    NSError *error = nil;
    [handler performRequests:@[request] error:&error];
    if (error) {
      [capBox clearImage];
      napi_throw_error(env, nullptr, [[error localizedDescription] UTF8String]);
      return nullptr;
    }

    NSMutableArray *items = [NSMutableArray array];
    for (VNRecognizedTextObservation *obs in request.results) {
      VNRecognizedText *candidate = [[obs topCandidates:1] firstObject];
      if (!candidate || candidate.string.length == 0) continue;
      if (query.length > 0 && [candidate.string rangeOfString:query options:NSCaseInsensitiveSearch].location == NSNotFound) continue;
      CGRect bb = obs.boundingBox;
      CGFloat x = bb.origin.x * bounds.size.width;
      CGFloat w = bb.size.width * bounds.size.width;
      CGFloat h = bb.size.height * bounds.size.height;
      CGFloat y = (1.0 - bb.origin.y - bb.size.height) * bounds.size.height;
      [items addObject:@{
        @"text": candidate.string,
        @"confidence": @(candidate.confidence),
        @"x": @(x), @"y": @(y), @"width": @(w), @"height": @(h),
      }];
    }

    [capBox clearImage];

    NSMutableString *json = [NSMutableString stringWithString:@"{\"bounds\":{\"x\":0,\"y\":0,\"width\":"];
    [json appendFormat:@"%.1f,\"height\":%.1f},\"items\":[", bounds.size.width, bounds.size.height];
    for (NSUInteger i = 0; i < items.count; i++) {
      NSDictionary *it = items[i];
      if (i > 0) [json appendString:@","];
      [json appendFormat:@"{\"text\":\"%@\",\"confidence\":%.3f,\"x\":%.1f,\"y\":%.1f,\"width\":%.1f,\"height\":%.1f}",
        jsonEscape(it[@"text"]), [it[@"confidence"] doubleValue], [it[@"x"] doubleValue], [it[@"y"] doubleValue], [it[@"width"] doubleValue], [it[@"height"] doubleValue]];
    }
    [json appendString:@"]}"];
    napi_value result;
    napi_create_string_utf8(env, [json UTF8String], NAPI_AUTO_LENGTH, &result);
    return result;
  }
}

static napi_value Click(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  double x = 0, y = 0, clicks = 1;
  napi_get_value_double(env, args[0], &x);
  napi_get_value_double(env, args[1], &y);
  if (argc > 2) napi_get_value_double(env, args[2], &clicks);
  CGPoint p = CGPointMake(x, y);
  for (int i = 0; i < (int)clicks; i++) {
    CGEventRef down = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseDown, p, (CGMouseButton)kCGMouseButtonLeft);
    CGEventRef up = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseUp, p, (CGMouseButton)kCGMouseButtonLeft);
    // clickState 让系统把它识别成真正的双击（否则只是两次单击）
    CGEventSetIntegerValueField(down, kCGMouseEventClickState, i + 1);
    CGEventSetIntegerValueField(up, kCGMouseEventClickState, i + 1);
    CGEventPost(kCGHIDEventTap, down);
    CGEventPost(kCGHIDEventTap, up);
    CFRelease(down);
    CFRelease(up);
    usleep(80000);
  }
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

static napi_value WriteClipboard(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  size_t n = 0;
  napi_get_value_string_utf8(env, args[0], nullptr, 0, &n);
  char *buf = (char *)calloc(1, n + 1);
  napi_get_value_string_utf8(env, args[0], buf, n + 1, nullptr);
  NSString *text = [NSString stringWithUTF8String:buf];
  free(buf);
  NSPasteboard *board = [NSPasteboard generalPasteboard];
  [board clearContents];
  [board setString:text forType:NSPasteboardTypeString];
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

static CGEventFlags parseFlags(const std::string &s) {
  CGEventFlags flags = 0;
  if (s.find("cmd") != std::string::npos || s.find("command") != std::string::npos) flags |= kCGEventFlagMaskCommand;
  if (s.find("shift") != std::string::npos) flags |= kCGEventFlagMaskShift;
  if (s.find("option") != std::string::npos || s.find("alt") != std::string::npos) flags |= kCGEventFlagMaskAlternate;
  if (s.find("control") != std::string::npos || s.find("ctrl") != std::string::npos) flags |= kCGEventFlagMaskControl;
  return flags;
}

static napi_value Key(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  double keyCode = 0;
  napi_get_value_double(env, args[0], &keyCode);
  size_t n = 0;
  napi_get_value_string_utf8(env, args[1], nullptr, 0, &n);
  char *mods = (char *)calloc(1, n + 1);
  if (n > 0) napi_get_value_string_utf8(env, args[1], mods, n + 1, nullptr);
  CGEventFlags flags = parseFlags(std::string(mods));
  free(mods);

  CGEventRef down = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)keyCode, true);
  CGEventSetFlags(down, flags);
  CGEventRef up = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)keyCode, false);
  CGEventSetFlags(up, flags);
  CGEventPost(kCGHIDEventTap, down);
  CGEventPost(kCGHIDEventTap, up);
  CFRelease(down);
  CFRelease(up);
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

static napi_value TypeUnicode(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  size_t n = 0;
  napi_get_value_string_utf8(env, args[0], nullptr, 0, &n);
  char *buf = (char *)calloc(1, n + 1);
  napi_get_value_string_utf8(env, args[0], buf, n + 1, nullptr);
  NSString *text = [NSString stringWithUTF8String:buf];
  free(buf);
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  if (!text || text.length == 0) return undefined;

  // 直接注入 Unicode，不经过剪贴板，也不经过键盘布局（中文不会变乱码）
  NSUInteger index = 0;
  while (index < text.length) {
    NSUInteger len = MIN((NSUInteger)16, text.length - index);
    unichar buffer[16];
    [text getCharacters:buffer range:NSMakeRange(index, len)];
    CGEventRef down = CGEventCreateKeyboardEvent(NULL, 0, true);
    CGEventKeyboardSetUnicodeString(down, len, buffer);
    CGEventRef up = CGEventCreateKeyboardEvent(NULL, 0, false);
    CGEventKeyboardSetUnicodeString(up, len, buffer);
    CGEventPost(kCGHIDEventTap, down);
    CGEventPost(kCGHIDEventTap, up);
    CFRelease(down);
    CFRelease(up);
    index += len;
    usleep(12000);
  }
  return undefined;
}

static napi_value Screenshot(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  size_t n = 0;
  napi_get_value_string_utf8(env, args[0], nullptr, 0, &n);
  char *buf = (char *)calloc(1, n + 1);
  napi_get_value_string_utf8(env, args[0], buf, n + 1, nullptr);
  NSString *pathStr = [NSString stringWithUTF8String:buf];
  free(buf);

  if (!CGPreflightScreenCaptureAccess()) {
    napi_throw_error(env, nullptr, "no_screen_capture_permission");
    return nullptr;
  }

  PetAsyncBox *shareBox = [PetAsyncBox new];
  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  for (int attempt = 0; attempt < 6; attempt++) {
    [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent * _Nullable c, NSError * _Nullable e) {
      shareBox.content = c;
      shareBox.error = e;
      dispatch_semaphore_signal(sem);
    }];
    dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC)));
    if ([(SCShareableContent *)shareBox.content displays].count > 0) break;
    sem = dispatch_semaphore_create(0);
    usleep(400 * 1000);
  }
  SCShareableContent *content = (SCShareableContent *)shareBox.content;
  if (!content.displays.count) {
    napi_throw_error(env, nullptr, "no_displays");
    return nullptr;
  }
  SCDisplay *display = content.displays.firstObject;
  for (SCDisplay *d in content.displays) {
    if (d.displayID == CGMainDisplayID()) { display = d; break; }
  }
  SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
  SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
  config.showsCursor = NO;
  config.pixelFormat = kCVPixelFormatType_32BGRA;
  config.width = display.width;
  config.height = display.height;

  PetAsyncBox *capBox = [PetAsyncBox new];
  dispatch_semaphore_t capSem = dispatch_semaphore_create(0);
  [SCScreenshotManager captureImageWithFilter:filter configuration:config
      completionHandler:^(CGImageRef _Nullable img, NSError * _Nullable e) {
        if (img) [capBox setImage:img];
        capBox.error = e;
        dispatch_semaphore_signal(capSem);
      }];
  dispatch_semaphore_wait(capSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC)));
  CGImageRef image = [capBox image];
  if (!image) {
    napi_throw_error(env, nullptr, "capture_failed");
    return nullptr;
  }
  NSURL *url = [NSURL fileURLWithPath:pathStr];
  CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)url, CFSTR("public.png"), 1, NULL);
  if (dest) {
    CGImageDestinationAddImage(dest, image, NULL);
    CGImageDestinationFinalize(dest);
    CFRelease(dest);
  }
  [capBox clearImage];
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

static napi_value RequestScreenAccess(napi_env env, napi_callback_info info) {
  bool granted = CGRequestScreenCaptureAccess();
  napi_value result;
  napi_get_boolean(env, granted, &result);
  return result;
}

// 只查询、不弹窗：用来区分「没授权」和「刚弹窗还没点」
static napi_value PreflightScreenAccess(napi_env env, napi_callback_info info) {
  bool granted = CGPreflightScreenCaptureAccess();
  napi_value result;
  napi_get_boolean(env, granted, &result);
  return result;
}

// 只截「某个 App 自己的窗口」（不管它被别的窗口挡住），并 OCR
static napi_value OcrWindow(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    NSString *appName = @"";
    NSString *query = @"";
    if (argc > 0) {
      size_t n = 0;
      napi_get_value_string_utf8(env, argv[0], nullptr, 0, &n);
      char *buf = (char *)calloc(1, n + 1);
      napi_get_value_string_utf8(env, argv[0], buf, n + 1, nullptr);
      appName = [NSString stringWithUTF8String:buf];
      free(buf);
    }
    if (argc > 1) {
      size_t n = 0;
      napi_get_value_string_utf8(env, argv[1], nullptr, 0, &n);
      char *buf = (char *)calloc(1, n + 1);
      napi_get_value_string_utf8(env, argv[1], buf, n + 1, nullptr);
      query = [NSString stringWithUTF8String:buf];
      free(buf);
    }

    if (!CGPreflightScreenCaptureAccess()) {
      napi_throw_error(env, nullptr, "no_screen_capture_permission");
      return nullptr;
    }

    PetAsyncBox *shareBox = [PetAsyncBox new];
    for (int attempt = 0; attempt < 6; attempt++) {
      dispatch_semaphore_t shareSem = dispatch_semaphore_create(0);
      [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent * _Nullable c, NSError * _Nullable e) {
        shareBox.content = c;
        shareBox.error = e;
        dispatch_semaphore_signal(shareSem);
      }];
      dispatch_semaphore_wait(shareSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC)));
      if ([(SCShareableContent *)shareBox.content windows].count > 0) break;
      shareBox.error = nil;
      usleep(400 * 1000);
    }
    SCShareableContent *content = (SCShareableContent *)shareBox.content;
    NSError *shareError = shareBox.error;
    if (shareError || !content.windows.count) {
      napi_throw_error(env, nullptr, shareError ? [[shareError localizedDescription] UTF8String] : "no_windows");
      return nullptr;
    }

    SCWindow *target = nil;
    SCWindow *fallback = nil;
    for (SCWindow *w in content.windows) {
      NSString *owner = w.owningApplication.applicationName;
      if (!owner) continue;
      if ([owner caseInsensitiveCompare:appName] != NSOrderedSame) continue;
      if (!fallback) fallback = w;
      if (w.frame.size.width > 300 && w.frame.size.height > 300) { target = w; break; }
    }
    if (!target) target = fallback;
    if (!target) {
      napi_throw_error(env, nullptr, "window_not_found");
      return nullptr;
    }

    SCContentFilter *filter = nil;
    if (@available(macOS 13.0, *)) {
      filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:target];
    } else {
      filter = [[SCContentFilter alloc] initWithDisplay:content.displays.firstObject excludingWindows:@[]];
    }
    SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
    config.showsCursor = NO;
    config.pixelFormat = kCVPixelFormatType_32BGRA;
    CGFloat scale = 2.0;
    config.width = (NSUInteger)MAX((CGFloat)1, target.frame.size.width * scale);
    config.height = (NSUInteger)MAX((CGFloat)1, target.frame.size.height * scale);

    PetAsyncBox *capBox = [PetAsyncBox new];
    dispatch_semaphore_t captureSem = dispatch_semaphore_create(0);
    [SCScreenshotManager captureImageWithFilter:filter configuration:config
        completionHandler:^(CGImageRef _Nullable img, NSError * _Nullable e) {
          if (img) [capBox setImage:img];
          capBox.error = e;
          dispatch_semaphore_signal(captureSem);
        }];
    dispatch_semaphore_wait(captureSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC)));
    CGImageRef image = [capBox image];
    if (!image) {
      NSError *captureError = capBox.error;
      napi_throw_error(env, nullptr, captureError ? [[captureError localizedDescription] UTF8String] : "capture_failed");
      return nullptr;
    }

    NSString *json = ocrJson(image, target.frame, query);
    [capBox clearImage];
    if (!json) {
      napi_throw_error(env, nullptr, "ocr_failed");
      return nullptr;
    }
    napi_value result;
    napi_create_string_utf8(env, [json UTF8String], NAPI_AUTO_LENGTH, &result);
    return result;
  }
}

// 直接把鼠标事件发给指定进程（无视压在上面的其它窗口）
static napi_value ClickPid(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value args[4];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  double pid = 0, x = 0, y = 0, clicks = 1;
  napi_get_value_double(env, args[0], &pid);
  napi_get_value_double(env, args[1], &x);
  napi_get_value_double(env, args[2], &y);
  if (argc > 3) napi_get_value_double(env, args[3], &clicks);
  CGPoint p = CGPointMake(x, y);
  for (int i = 0; i < (int)clicks; i++) {
    CGEventRef down = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseDown, p, (CGMouseButton)kCGMouseButtonLeft);
    CGEventRef up = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseUp, p, (CGMouseButton)kCGMouseButtonLeft);
    CGEventSetIntegerValueField(down, kCGMouseEventClickState, i + 1);
    CGEventSetIntegerValueField(up, kCGMouseEventClickState, i + 1);
    CGEventPostToPid((pid_t)pid, down);
    CGEventPostToPid((pid_t)pid, up);
    CFRelease(down);
    CFRelease(up);
    usleep(80000);
  }
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

// 给指定进程直接注入 Unicode 文字（不抢键盘焦点，也不会打到别的窗口）
static napi_value TypeUnicodePid(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  double pid = 0;
  napi_get_value_double(env, args[0], &pid);
  size_t n = 0;
  napi_get_value_string_utf8(env, args[1], nullptr, 0, &n);
  char *buf = (char *)calloc(1, n + 1);
  napi_get_value_string_utf8(env, args[1], buf, n + 1, nullptr);
  NSString *text = [NSString stringWithUTF8String:buf];
  free(buf);
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  if (!text || text.length == 0) return undefined;

  NSUInteger index = 0;
  while (index < text.length) {
    NSUInteger len = MIN((NSUInteger)16, text.length - index);
    unichar buffer[16];
    [text getCharacters:buffer range:NSMakeRange(index, len)];
    CGEventRef down = CGEventCreateKeyboardEvent(NULL, 0, true);
    CGEventKeyboardSetUnicodeString(down, len, buffer);
    CGEventRef up = CGEventCreateKeyboardEvent(NULL, 0, false);
    CGEventKeyboardSetUnicodeString(up, len, buffer);
    CGEventPostToPid((pid_t)pid, down);
    CGEventPostToPid((pid_t)pid, up);
    CFRelease(down);
    CFRelease(up);
    index += len;
    usleep(12000);
  }
  return undefined;
}

// 给指定进程发按键
static napi_value KeyPid(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  double pid = 0, keyCode = 0;
  napi_get_value_double(env, args[0], &pid);
  napi_get_value_double(env, args[1], &keyCode);
  size_t n = 0;
  napi_get_value_string_utf8(env, args[2], nullptr, 0, &n);
  char *mods = (char *)calloc(1, n + 1);
  if (n > 0) napi_get_value_string_utf8(env, args[2], mods, n + 1, nullptr);
  CGEventFlags flags = parseFlags(std::string(mods));
  free(mods);

  CGEventRef down = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)keyCode, true);
  CGEventSetFlags(down, flags);
  CGEventRef up = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)keyCode, false);
  CGEventSetFlags(up, flags);
  CGEventPostToPid((pid_t)pid, down);
  CGEventPostToPid((pid_t)pid, up);
  CFRelease(down);
  CFRelease(up);
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

// 截某个 App 自己的窗口存成 PNG（调试用）
static napi_value ScreenshotWindow(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    NSString *appName = @"";
    NSString *pathStr = @"";
    if (argc > 0) {
      size_t n = 0;
      napi_get_value_string_utf8(env, argv[0], nullptr, 0, &n);
      char *buf = (char *)calloc(1, n + 1);
      napi_get_value_string_utf8(env, argv[0], buf, n + 1, nullptr);
      appName = [NSString stringWithUTF8String:buf];
      free(buf);
    }
    if (argc > 1) {
      size_t n = 0;
      napi_get_value_string_utf8(env, argv[1], nullptr, 0, &n);
      char *buf = (char *)calloc(1, n + 1);
      napi_get_value_string_utf8(env, argv[1], buf, n + 1, nullptr);
      pathStr = [NSString stringWithUTF8String:buf];
      free(buf);
    }
    if (!CGPreflightScreenCaptureAccess()) {
      napi_throw_error(env, nullptr, "no_screen_capture_permission");
      return nullptr;
    }

    PetAsyncBox *shareBox = [PetAsyncBox new];
    dispatch_semaphore_t shareSem = dispatch_semaphore_create(0);
    for (int attempt = 0; attempt < 6; attempt++) {
      [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent * _Nullable c, NSError * _Nullable e) {
        shareBox.content = c;
        shareBox.error = e;
        dispatch_semaphore_signal(shareSem);
      }];
      dispatch_semaphore_wait(shareSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC)));
      if ([(SCShareableContent *)shareBox.content windows].count > 0) break;
      shareSem = dispatch_semaphore_create(0);
      usleep(400 * 1000);
    }
    SCShareableContent *content = (SCShareableContent *)shareBox.content;
    if (!content.windows.count) {
      napi_throw_error(env, nullptr, "no_windows");
      return nullptr;
    }

    SCWindow *target = nil;
    SCWindow *fallback = nil;
    for (SCWindow *w in content.windows) {
      NSString *owner = w.owningApplication.applicationName;
      if (!owner) continue;
      if ([owner caseInsensitiveCompare:appName] != NSOrderedSame) continue;
      if (!fallback) fallback = w;
      if (w.frame.size.width > 300 && w.frame.size.height > 300) { target = w; break; }
    }
    if (!target) target = fallback;
    if (!target) {
      napi_throw_error(env, nullptr, "window_not_found");
      return nullptr;
    }

    SCContentFilter *filter = nil;
    if (@available(macOS 13.0, *)) {
      filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:target];
    } else {
      filter = [[SCContentFilter alloc] initWithDisplay:content.displays.firstObject excludingWindows:@[]];
    }
    SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
    config.showsCursor = NO;
    config.pixelFormat = kCVPixelFormatType_32BGRA;
    config.width = (NSUInteger)MAX((CGFloat)1, target.frame.size.width * 2);
    config.height = (NSUInteger)MAX((CGFloat)1, target.frame.size.height * 2);

    PetAsyncBox *capBox = [PetAsyncBox new];
    dispatch_semaphore_t captureSem = dispatch_semaphore_create(0);
    [SCScreenshotManager captureImageWithFilter:filter configuration:config
        completionHandler:^(CGImageRef _Nullable img, NSError * _Nullable e) {
          if (img) [capBox setImage:img];
          capBox.error = e;
          dispatch_semaphore_signal(captureSem);
        }];
    dispatch_semaphore_wait(captureSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC)));
    CGImageRef image = [capBox image];
    if (!image) {
      NSError *captureError = capBox.error;
      napi_throw_error(env, nullptr, captureError ? [[captureError localizedDescription] UTF8String] : "capture_failed");
      return nullptr;
    }
    NSURL *url = [NSURL fileURLWithPath:pathStr];
    CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)url, CFSTR("public.png"), 1, NULL);
    if (dest) {
      CGImageDestinationAddImage(dest, image, NULL);
      CGImageDestinationFinalize(dest);
      CFRelease(dest);
    }
    [capBox clearImage];
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    return undefined;
  }
}

// 读剪贴板里的文本（用来确认「送出去的到底是不是原话」）
static napi_value ReadClipboard(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSPasteboard *board = [NSPasteboard generalPasteboard];
    NSString *text = [board stringForType:NSPasteboardTypeString];
    if (!text) text = @"";
    napi_value value;
    napi_create_string_utf8(env, [text UTF8String], NAPI_AUTO_LENGTH, &value);
    return value;
  }
}

// 当前前台应用（名字 / 进程号 / bundle id）
static napi_value FrontmostApp(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSRunningApplication *front = [[NSWorkspace sharedWorkspace] frontmostApplication];
    NSDictionary *dict = @{
      @"name": front.localizedName ?: @"",
      @"pid": @(front.processIdentifier),
      @"bundleId": front.bundleIdentifier ?: @"",
    };
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:nil];
    NSString *json = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"{}";
    napi_value value;
    napi_create_string_utf8(env, [json UTF8String], NAPI_AUTO_LENGTH, &value);
    return value;
  }
}

// 列出屏幕上的窗口（owner / 层级 / 位置 / 进程号 / 是否前台）
static napi_value WinList(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSRunningApplication *front = [[NSWorkspace sharedWorkspace] frontmostApplication];
    int frontPid = front.processIdentifier;

    // CGWindow 的公开 API 没有 bundle id 字段，用 pid 反查
    NSMutableDictionary<NSNumber *, NSString *> *bundleByPid = [NSMutableDictionary dictionary];
    for (NSRunningApplication *app in [[NSWorkspace sharedWorkspace] runningApplications]) {
      if (app.bundleIdentifier) bundleByPid[@(app.processIdentifier)] = app.bundleIdentifier;
    }

    CFArrayRef raw = CGWindowListCopyWindowInfo((CGWindowListOption)kCGWindowListOptionOnScreenOnly, kCGNullWindowID);
    NSMutableArray *list = [NSMutableArray array];
    for (NSDictionary *w in (__bridge NSArray *)raw) {
      NSString *owner = w[(id)kCGWindowOwnerName] ?: @"";
      NSString *name = w[(id)kCGWindowName] ?: @"";
      NSNumber *layer = w[(id)kCGWindowLayer] ?: @(-1);
      NSNumber *wid = w[(id)kCGWindowNumber] ?: @(0);
      NSNumber *ownerPid = w[(id)kCGWindowOwnerPID] ?: @(0);
      NSString *bundleId = bundleByPid[ownerPid] ?: @"";
      NSDictionary *b = w[(id)kCGWindowBounds];
      [list addObject:@{
        @"id": wid,
        @"owner": owner,
        @"name": name,
        @"layer": layer,
        @"pid": ownerPid,
        @"bundleId": bundleId,
        @"frontmost": @(ownerPid.intValue == frontPid),
        @"x": b[@"X"] ?: @0,
        @"y": b[@"Y"] ?: @0,
        @"w": b[@"Width"] ?: @0,
        @"h": b[@"Height"] ?: @0,
      }];
    }
    NSData *data = [NSJSONSerialization dataWithJSONObject:list options:0 error:nil];
    NSString *json = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"[]";
    napi_value result;
    napi_create_string_utf8(env, [json UTF8String], NAPI_AUTO_LENGTH, &result);
    return result;
  }
}

// 用旧的 CGWindowListCreateImage 截某个窗口（窗口被挡住也能截到）
static napi_value CaptureWindowLegacy(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 2;
    napi_value args[2];
    napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
    double windowId = 0;
    napi_get_value_double(env, args[0], &windowId);
    size_t n = 0;
    napi_get_value_string_utf8(env, args[1], nullptr, 0, &n);
    char *buf = (char *)calloc(1, n + 1);
    napi_get_value_string_utf8(env, args[1], buf, n + 1, nullptr);
    NSString *pathStr = [NSString stringWithUTF8String:buf];
    free(buf);

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunavailable-declarations"
    typedef CGImageRef (*CreateWindowImageFn)(CGRect, CGWindowListOption, CGWindowID, CGWindowImageOption);
    static CreateWindowImageFn legacyCreateImage = NULL;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
      legacyCreateImage = (CreateWindowImageFn)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    });
    CGImageRef image = NULL;
    if (legacyCreateImage) {
      image = legacyCreateImage(
          CGRectNull, kCGWindowListOptionIncludingWindow, (CGWindowID)windowId,
          kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution);
    }
#pragma clang diagnostic pop
    if (!image) {
      napi_throw_error(env, nullptr, "capture_failed");
      return nullptr;
    }
    NSURL *url = [NSURL fileURLWithPath:pathStr];
    CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)url, CFSTR("public.png"), 1, NULL);
    if (dest) {
      CGImageDestinationAddImage(dest, image, NULL);
      CGImageDestinationFinalize(dest);
      CFRelease(dest);
    }
    CGImageRelease(image);
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    return undefined;
  }
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "ocr", NAPI_AUTO_LENGTH, Ocr, nullptr, &fn);
  napi_set_named_property(env, exports, "ocr", fn);
  napi_create_function(env, "click", NAPI_AUTO_LENGTH, Click, nullptr, &fn);
  napi_set_named_property(env, exports, "click", fn);
  napi_create_function(env, "writeClipboard", NAPI_AUTO_LENGTH, WriteClipboard, nullptr, &fn);
  napi_set_named_property(env, exports, "writeClipboard", fn);
  napi_create_function(env, "readClipboard", NAPI_AUTO_LENGTH, ReadClipboard, nullptr, &fn);
  napi_set_named_property(env, exports, "readClipboard", fn);
  napi_create_function(env, "frontmostApp", NAPI_AUTO_LENGTH, FrontmostApp, nullptr, &fn);
  napi_set_named_property(env, exports, "frontmostApp", fn);
  napi_create_function(env, "key", NAPI_AUTO_LENGTH, Key, nullptr, &fn);
  napi_set_named_property(env, exports, "key", fn);
  napi_create_function(env, "typeUnicode", NAPI_AUTO_LENGTH, TypeUnicode, nullptr, &fn);
  napi_set_named_property(env, exports, "typeUnicode", fn);
  napi_create_function(env, "screenshot", NAPI_AUTO_LENGTH, Screenshot, nullptr, &fn);
  napi_set_named_property(env, exports, "screenshot", fn);
  napi_create_function(env, "requestScreenAccess", NAPI_AUTO_LENGTH, RequestScreenAccess, nullptr, &fn);
  napi_set_named_property(env, exports, "requestScreenAccess", fn);
  napi_create_function(env, "preflightScreenAccess", NAPI_AUTO_LENGTH, PreflightScreenAccess, nullptr, &fn);
  napi_set_named_property(env, exports, "preflightScreenAccess", fn);
  napi_create_function(env, "ocrWindow", NAPI_AUTO_LENGTH, OcrWindow, nullptr, &fn);
  napi_set_named_property(env, exports, "ocrWindow", fn);
  napi_create_function(env, "clickPid", NAPI_AUTO_LENGTH, ClickPid, nullptr, &fn);
  napi_set_named_property(env, exports, "clickPid", fn);
  napi_create_function(env, "typeUnicodePid", NAPI_AUTO_LENGTH, TypeUnicodePid, nullptr, &fn);
  napi_set_named_property(env, exports, "typeUnicodePid", fn);
  napi_create_function(env, "keyPid", NAPI_AUTO_LENGTH, KeyPid, nullptr, &fn);
  napi_set_named_property(env, exports, "keyPid", fn);
  napi_create_function(env, "screenshotWindow", NAPI_AUTO_LENGTH, ScreenshotWindow, nullptr, &fn);
  napi_set_named_property(env, exports, "screenshotWindow", fn);
  napi_create_function(env, "winList", NAPI_AUTO_LENGTH, WinList, nullptr, &fn);
  napi_set_named_property(env, exports, "winList", fn);
  napi_create_function(env, "captureWindowLegacy", NAPI_AUTO_LENGTH, CaptureWindowLegacy, nullptr, &fn);
  napi_set_named_property(env, exports, "captureWindowLegacy", fn);
  return exports;
}

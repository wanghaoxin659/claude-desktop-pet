// 在 Electron 主进程内直接执行 AppleScript / JXA。
// 让 Apple Events 和 UI Scripting 使用桌宠 App 自己的 TCC 授权，
// 避免子进程 osascript 被系统单独拒绝。
#import <Foundation/Foundation.h>
#import <OSAKit/OSAKit.h>
#include <node_api.h>
#include <string>

// AppleScript 最长允许阻塞多久（秒）。
// 超时后放弃并报错，绝不让主线程被一条卡死的脚本永久锁死
// ——主线程一卡，整个桌宠窗口就失去响应，桌面看起来像死机。
static const long OSA_TIMEOUT_SEC = 8;

// 用 ARC 对象装结果：后台线程写、主线程读，生命周期由强引用保证，
// 不会像 __block 那样出现 use-after-free。
@interface OsaBox : NSObject
@property (nonatomic, strong) NSString *output;
@property (nonatomic, strong) NSString *error;
@end

@implementation OsaBox
@end

static napi_value Run(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 1) {
    napi_throw_type_error(env, nullptr, "script is required");
    return nullptr;
  }

  size_t scriptLen = 0;
  napi_get_value_string_utf8(env, args[0], nullptr, 0, &scriptLen);
  std::string script(scriptLen, '\0');
  napi_get_value_string_utf8(env, args[0], &script[0], scriptLen + 1, &scriptLen);

  std::string language = "AppleScript";
  if (argc > 1) {
    napi_valuetype type;
    napi_typeof(env, args[1], &type);
    if (type == napi_string) {
      size_t langLen = 0;
      napi_get_value_string_utf8(env, args[1], nullptr, 0, &langLen);
      language.resize(langLen);
      napi_get_value_string_utf8(env, args[1], &language[0], langLen + 1, &langLen);
    }
  }

  @autoreleasepool {
    NSString *source = [NSString stringWithUTF8String:script.c_str()];
    NSString *langName = [NSString stringWithUTF8String:language.c_str()];
    OsaBox *box = [[OsaBox alloc] init];

    // 放到后台线程执行，主线程最多等 OSA_TIMEOUT_SEC 秒
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      @autoreleasepool {
        OSALanguage *osaLanguage = [OSALanguage languageForName:langName];
        if (!osaLanguage) osaLanguage = [OSALanguage defaultLanguage];
        OSAScript *osaScript = [[OSAScript alloc] initWithSource:source language:osaLanguage];

        NSDictionary *errorInfo = nil;
        NSAppleEventDescriptor *result = [osaScript executeAndReturnError:&errorInfo];
        if (errorInfo) {
          box.error = [errorInfo description] ?: @"AppleScript failed";
        } else {
          box.output = [result stringValue] ?: @"";
        }
      }
      dispatch_semaphore_signal(sem);
    });

    long wait = dispatch_semaphore_wait(
        sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(OSA_TIMEOUT_SEC * NSEC_PER_SEC)));
    if (wait != 0) {
      // 超时：后台线程还在跑，但它已经影响不到我们了
      napi_throw_error(env, nullptr, "applescript_timeout");
      return nullptr;
    }

    if (box.error) {
      napi_throw_error(env, nullptr, [box.error UTF8String]);
      return nullptr;
    }

    NSString *output = box.output ?: @"";
    napi_value value;
    napi_create_string_utf8(env, [output UTF8String], NAPI_AUTO_LENGTH, &value);
    return value;
  }
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "run", NAPI_AUTO_LENGTH, Run, nullptr, &fn);
  napi_set_named_property(env, exports, "run", fn);
  return exports;
}

// 在 Electron 主进程内直接执行 AppleScript / JXA。
// 让 Apple Events 和 UI Scripting 使用桌宠 App 自己的 TCC 授权，
// 避免子进程 osascript 被系统单独拒绝。
#import <Foundation/Foundation.h>
#import <OSAKit/OSAKit.h>
#include <node_api.h>
#include <string>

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
    OSALanguage *osaLanguage = [OSALanguage languageForName:[NSString stringWithUTF8String:language.c_str()]];
    if (!osaLanguage) osaLanguage = [OSALanguage defaultLanguage];
    OSAScript *osaScript = [[OSAScript alloc] initWithSource:source language:osaLanguage];

    NSDictionary *errorInfo = nil;
    NSAppleEventDescriptor *result = [osaScript executeAndReturnError:&errorInfo];
    if (errorInfo) {
      NSString *detail = [errorInfo description] ?: @"AppleScript failed";
      napi_throw_error(env, nullptr, [detail UTF8String]);
      return nullptr;
    }

    NSString *output = result ? [result stringValue] : @"";
    if (!output) output = @"";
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

// Start Node (nodejs-mobile's libnode.so) with the given arguments. It returns only when Node
// exits, so ServerPlugin calls it on a thread of its own, once per process: Node can't be started
// twice in one process.
#include <jni.h>

#include <cstring>
#include <string>
#include <vector>

#include "node.h"

extern "C" JNIEXPORT jint JNICALL
Java_app_looptone_NodeServer_startNode(JNIEnv* env, jobject /* this */, jobjectArray arguments) {
  const jsize count = env->GetArrayLength(arguments);

  std::vector<std::string> args;
  args.reserve(count);
  for (jsize i = 0; i < count; i++) {
    auto value = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
    const char* chars = env->GetStringUTFChars(value, nullptr);
    args.emplace_back(chars);
    env->ReleaseStringUTFChars(value, chars);
    env->DeleteLocalRef(value);
  }

  // libuv needs every argument in one contiguous block of memory. Node keeps using it, so it is
  // never freed: it lives as long as the process.
  size_t size = 0;
  for (const auto& arg : args) size += arg.size() + 1;
  char* block = new char[size];
  std::vector<char*> argv;
  char* at = block;
  for (const auto& arg : args) {
    std::memcpy(at, arg.c_str(), arg.size() + 1);
    argv.push_back(at);
    at += arg.size() + 1;
  }
  argv.push_back(nullptr);

  return node::Start(static_cast<int>(args.size()), argv.data());
}

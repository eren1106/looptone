# liblooptone_node.so: the JNI function that starts Node (node_start.cpp), linked against
# nodejs-mobile's libnode.so. LIBNODE_DIR is the unpacked nodejs-mobile release
# (scripts/tauri.ts downloads it), with bin/<ABI>/libnode.so and include/node/.
cmake_minimum_required(VERSION 3.22)
project(looptone_node CXX)

if(NOT LIBNODE_DIR)
  message(FATAL_ERROR "Set LIBNODE_DIR to the unpacked nodejs-mobile release")
endif()

add_library(node SHARED IMPORTED)
set_target_properties(node PROPERTIES IMPORTED_LOCATION "${LIBNODE_DIR}/bin/${ANDROID_ABI}/libnode.so")

add_library(looptone_node SHARED node_start.cpp)
set_target_properties(looptone_node PROPERTIES CXX_STANDARD 20)
target_include_directories(looptone_node PRIVATE "${LIBNODE_DIR}/include/node")
target_link_libraries(looptone_node node log)

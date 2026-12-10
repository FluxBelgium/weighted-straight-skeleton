cmake_minimum_required(VERSION 3.14)

project(straight_skeleton)

set(CMAKE_CXX_STANDARD 20)

include_directories(${CMAKE_CURRENT_SOURCE_DIR}/lib/CGAL-5.6.2/include)
include_directories(${CMAKE_CURRENT_SOURCE_DIR}/lib/boost_1_87_0)
include_directories(${CMAKE_CURRENT_SOURCE_DIR}/lib/gmp-6.2.1)
include_directories(${CMAKE_CURRENT_SOURCE_DIR}/lib/mpfr-4.2.0/src)

set(CGAL_INCLUDE ${CMAKE_CURRENT_SOURCE_DIR}/lib/CGAL-5.6.2/include)
set(BOOST_INCLUDE ${CMAKE_CURRENT_SOURCE_DIR}/lib/boost_1_87_0)

# Without a build type CMake compiles with no optimisation, which runs each call about 7 times slower.
if (NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif ()

add_executable(main main.cpp)

if (EMSCRIPTEN) 
    set(CMAKE_EXECUTABLE_SUFFIX ".js")

    # Native Wasm exceptions, at compile and link time, so that C++ catches them: construct_skeleton catches what the
    # build throws, the step cap of patches/ included, and returns a null skeleton, freeing the builder on the way.
    # Without them the throw crosses into JS past every destructor, leaving about 22 KB behind per call. They cost
    # about 5 % of a build, and need Chrome 95, Firefox 100, Safari 15.2 or Node 17.
    target_compile_options(main PRIVATE -fwasm-exceptions)
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -fwasm-exceptions")

    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -O3")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s ALLOW_MEMORY_GROWTH=1")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s DEMANGLE_SUPPORT=1")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s ASSERTIONS=1")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} --no-entry")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s SINGLE_FILE")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s ENVIRONMENT='web,node'")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s MODULARIZE=1")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s NO_EXIT_RUNTIME=1")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s EXPORTED_FUNCTIONS=['_malloc','_free','_create_weighted_straight_skeleton']")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s EXPORTED_RUNTIME_METHODS=['ccall','cwrap']")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s NODEJS_CATCH_EXIT=0")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s NODEJS_CATCH_REJECTION=0")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s EXPORT_ES6=1")
    set(EMSCRIPTEN_LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS} -s USE_ES6_IMPORT_META=0")



    set_target_properties(main PROPERTIES LINK_FLAGS "${EMSCRIPTEN_LINK_FLAGS}")
endif ()
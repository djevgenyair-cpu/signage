cmake_minimum_required(VERSION 3.14)
project(tvizion_watchdog LANGUAGES CXX)

# Сторож плеера: без окна и консоли, перезапускает tvizion_player.exe
# при закрытии, падении или зависании. Ставится рядом с плеером.
add_executable(tvizion_watchdog WIN32 "main.cpp")
target_compile_features(tvizion_watchdog PRIVATE cxx_std_17)
target_compile_definitions(tvizion_watchdog PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)
target_compile_options(tvizion_watchdog PRIVATE /W4 /EHsc /utf-8)
target_link_libraries(tvizion_watchdog PRIVATE shell32 user32)

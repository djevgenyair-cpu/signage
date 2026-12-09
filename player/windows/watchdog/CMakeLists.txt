cmake_minimum_required(VERSION 3.14)
project(signage_watchdog LANGUAGES CXX)

# Сторож плеера: без окна и консоли, перезапускает signage_player.exe
# при закрытии, падении или зависании. Ставится рядом с плеером.
add_executable(signage_watchdog WIN32 "main.cpp")
target_compile_features(signage_watchdog PRIVATE cxx_std_17)
target_compile_definitions(signage_watchdog PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)
target_compile_options(signage_watchdog PRIVATE /W4 /EHsc /utf-8)
target_link_libraries(signage_watchdog PRIVATE shell32 user32)

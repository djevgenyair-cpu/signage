cmake_minimum_required(VERSION 3.14)
project(tveasy_watchdog LANGUAGES CXX)

# Сторож плеера: без окна и консоли, перезапускает tveasy_player.exe
# при закрытии, падении или зависании. Ставится рядом с плеером.
add_executable(tveasy_watchdog WIN32 "main.cpp")
target_compile_features(tveasy_watchdog PRIVATE cxx_std_17)
target_compile_definitions(tveasy_watchdog PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)
target_compile_options(tveasy_watchdog PRIVATE /W4 /EHsc /utf-8)
target_link_libraries(tveasy_watchdog PRIVATE shell32 user32)

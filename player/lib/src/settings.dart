import 'package:shared_preferences/shared_preferences.dart';

/// Настройки устройства: адрес сервера и токен, выданный при регистрации.
class Settings {
  Settings._(this._prefs);

  final SharedPreferences _prefs;

  /// Адрес можно зашить при сборке: --dart-define=SERVER_URL=http://10.0.0.5:8080
  static const _defaultServer = String.fromEnvironment('SERVER_URL');

  static Future<Settings> load() async => Settings._(await SharedPreferences.getInstance());

  String? get serverUrl => _prefs.getString('serverUrl') ?? (_defaultServer.isEmpty ? null : _defaultServer);
  Future<void> setServerUrl(String value) => _prefs.setString('serverUrl', value);

  String? get token => _prefs.getString('token');
  Future<void> setToken(String? value) => value == null ? _prefs.remove('token') : _prefs.setString('token', value);
}

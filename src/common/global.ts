import * as vscode from "vscode";
import { ExtensionContext } from "vscode";

const prefix = "vscode-office";

export class Global {
  public static context: ExtensionContext;

  public static async init(context: ExtensionContext) {
    Global.context = context;
  }

  /**
   * get configuration from vscode setting.
   * @param key config key
   */
  public static getConfig<T>(key: string, defaultValue?: T): T {
    const config = vscode.workspace.getConfiguration(prefix);
    // The VS Code API has no overload that accepts an explicit `undefined` default, so
    // the optional parameter is narrowed away here instead of at every call site.
    return defaultValue === undefined
      ? (config.get<T>(key) as T)
      : config.get<T>(key, defaultValue);
  }

  /**
   * update config for vscode, config must def in package.json.
   * @param name  config name
   * @param value config value
   */
  public static async updateConfig(name: string, value: any) {
    const config = vscode.workspace.getConfiguration(prefix);
    const meta = config.inspect(name);
    const newValue = meta?.defaultValue == value ? undefined : value;
    await config.update(name, newValue, true);
  }
}

type TitlebarElectron = Pick<typeof import('electron'), 'BrowserWindow' | 'Menu'>;
type TitlebarArgument = string | number | undefined;

export interface TitlebarNativeEvaluation {
  <Result, Argument extends TitlebarArgument = undefined>(
    callback: (electron: TitlebarElectron, argument: Argument) => Result | Promise<Result>,
    argument?: Argument
  ): Promise<Result>;
}

export function titlebarNativeEvaluation(
  evaluateMain: <Result>(expression: string) => Promise<Result>
): TitlebarNativeEvaluation {
  return <Result, Argument extends TitlebarArgument = undefined>(
    callback: (electron: TitlebarElectron, argument: Argument) => Result | Promise<Result>,
    argument?: Argument
  ): Promise<Result> => {
    const electron =
      "process.getBuiltinModule('module').createRequire(process.execPath)('electron')";
    const value = argument === undefined ? 'undefined' : JSON.stringify(argument);
    return evaluateMain<Result>(`(${callback.toString()})(${electron},${value})`);
  };
}

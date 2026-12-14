export async function exerciseRendererSleepWake({
  BrowserWindow,
  dialog,
  powerMonitor,
}: typeof import('electron')) {
  const contents = BrowserWindow.getAllWindows()[0].webContents;
  const pid = contents.getOSProcessId();
  const realNow = Date.now;
  const execute = contents.executeJavaScript;
  const showMessageBox = dialog.showMessageBox;
  const waypointTest = process.env.WAYPOINT_TEST;
  const dialogs: string[] = [];
  let loads = 0;
  let answers = 0;
  const onLoad = () => {
    loads++;
  };
  contents.on('did-start-loading', onLoad);
  dialog.showMessageBox = (async (...args: unknown[]) => {
    dialogs.push((args.at(-1) as Electron.MessageBoxOptions).message);
    return { response: 0, checkboxChecked: false };
  }) as typeof dialog.showMessageBox;
  process.env.WAYPOINT_TEST = '0';
  try {
    for (const powerEvents of [true, false]) {
      let answered!: () => void;
      const nextAnswer = new Promise<void>((resolve) => {
        answered = resolve;
      });
      contents.executeJavaScript = function (code, userGesture) {
        const reply = execute.call(this, code, userGesture);
        if (code === '1')
          void reply
            .then(() => {
              answers++;
              answered();
            })
            .catch(() => undefined);
        return reply;
      };
      if (powerEvents) {
        powerMonitor.emit('suspend');
        contents.emit('unresponsive');
      }
      Date.now = () => realNow() + (powerEvents ? 3_600_000 : 7_200_000);
      if (powerEvents) powerMonitor.emit('resume');
      contents.emit('unresponsive');
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          nextAnswer,
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(
              () => reject(new Error('No renderer heartbeat after wake')),
              12_000
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout);
        Date.now = realNow;
      }
    }
    return { pid, finalPid: contents.getOSProcessId(), dialogs, loads, answers };
  } finally {
    Date.now = realNow;
    contents.executeJavaScript = execute;
    dialog.showMessageBox = showMessageBox;
    if (waypointTest === undefined) delete process.env.WAYPOINT_TEST;
    else process.env.WAYPOINT_TEST = waypointTest;
    contents.removeListener('did-start-loading', onLoad);
  }
}

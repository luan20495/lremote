// What a Mac without Touch ID does when an app asks for the person.
const { app, systemPreferences, BrowserWindow } = require('electron');
app.whenReady().then(() => {
  new BrowserWindow({ width: 500, height: 300 });
  console.log('can use Touch ID:', systemPreferences.canPromptTouchID());
  const t = Date.now();
  systemPreferences.promptTouchID('check that it is you').then(() => console.log('yes', Date.now() - t), (e) => console.log('no', Date.now() - t, e.message));
  setTimeout(() => app.exit(0), 25000);
});

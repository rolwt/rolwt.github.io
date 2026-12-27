// What the Notes screen says about alerts.
export function alertState({ supported, iphone, installed, permission, on }) {
  const says = (text) => ({ button: false, text });
  if (on) return says("");
  if (!supported) {
    if (!iphone) return says("This browser cannot show alerts.");
    return says(installed ? "Alerts need iOS 16.4 or newer. Update your phone." : "To get alerts, add ROL Worship Team to your Home Screen and open it from there.");
  }
  if (permission === "denied") return says("Alerts are blocked. Allow notifications for ROL Worship Team in your phone's settings.");
  return { button: true, text: "" };
}

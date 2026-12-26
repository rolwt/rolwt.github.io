// The published Google script. It gives out songs only with a member's password (or the team password while there are no members).
export const SCRIPT_URL = ["localhost", "127.0.0.1"].includes(location.hostname) ? "/fake"
  : "https://script.google.com/macros/s/AKfycbzmvTBSMMucw4U-4KKjYFzapEv90Wy9AUWklHfE1rRf3XiAq0ZdWLVN7qyh1Fyt40s2/exec";

// The public half of the alert key. It must match ALERT_PUBLIC in the script's properties.
export const ALERT_KEY = "BK_fMoqxuzcRcOTHCMTHlrx-tX9ifEY4Uu8m3UMd7YJIIEZxkSiWKMVfNisP7zEN8vZsFZOjK01yt-Kk8OXUytg";

self.addEventListener("push", (e) => e.waitUntil(self.registration.showNotification("Songbook", { body: "New team note" })));

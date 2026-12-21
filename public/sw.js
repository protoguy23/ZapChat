self.addEventListener("push", function (event) {
  let data = {};

  try {
    if (event.data) {
      data = event.data.json();
    }
  } catch (error) {
    data = {
      title: "ZapChat",
      body: event.data
        ? event.data.text()
        : "You received a new message!"
    };
  }

  const title = data.title || "ZapChat";
  const isCall = String(data.tag || "").startsWith("zapchat-call-");

  const options = {
    body: data.body || "You received a new message!",
    tag: data.tag || "zapchat-message",
    renotify: true,
    data: {
      url: data.url || "/",
      call: isCall
    }
  };

  event.waitUntil(
    self.registration.showNotification(title, options)
  );
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();

  const url = event.notification.data?.url || "/";

  event.waitUntil(
    clients.matchAll({
      type: "window",
      includeUncontrolled: true
    }).then(function (windows) {
      for (const client of windows) {
        if ("focus" in client) {
          client.navigate(url);
          return client.focus();
        }
      }

      return clients.openWindow(url);
    })
  );
});

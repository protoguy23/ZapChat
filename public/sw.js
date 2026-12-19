
self.addEventListener("push", function (event) {
  var data = {};

  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = {
      body: "You received a new message!"
    };
  }

  event.waitUntil(
    self.registration.showNotification(
      data.title || "ZapChat",
      {
        body: data.body || "You received a new message!",
        data: {
          url: data.url || "/"
        }
      }
    )
  );
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();

  event.waitUntil(
    clients.openWindow(
      event.notification.data.url || "/"
    )
  );
});

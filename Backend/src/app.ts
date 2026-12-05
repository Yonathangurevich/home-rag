import { docsEmbedWorker } from "./services/docs-embed-worker";
import { startApp } from "./startup";
import { appConfig } from "./utils/app-config";


// start the server, ok = listen, err = exit(1):
startApp.start()
    .then(server => server.listen(appConfig.port, appConfig.host,
         () => {
            console.log(`Listening on http://${appConfig.host}:${appConfig.port}`);

            // start embedding the queued doc chunks in the background:
            docsEmbedWorker.start();
         }
    ))
    .catch(err => {
        console.error("Startup failed: ", err);
        process.exit(1);
});

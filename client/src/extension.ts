debugger;
import * as path from "path";
import {
  workspace as Workspace,
  ExtensionContext,
  TextDocument,
  WorkspaceFolder,
  Uri,
  WorkspaceConfiguration,
  services,
  LanguageClient,
  LanguageClientOptions,
  TransportKind,
} from "coc.nvim";

const SUPPORTED_EXTENSIONS = ["css", "scss", "less"];
const SUPPORTED_EXTENSION_REGEX = /\.(css|scss|less)$/;

let defaultClient: LanguageClient;
const clients: Map<string, LanguageClient> = new Map();

let _sortedWorkspaceFolders: string[] | undefined;
function sortedWorkspaceFolders(): string[] {
  if (_sortedWorkspaceFolders === void 0) {
    _sortedWorkspaceFolders = Workspace.workspaceFolders
      ? Workspace.workspaceFolders
        .map((folder) => {
          let result = folder.uri.toString();
          if (result.charAt(result.length - 1) !== "/") {
            result = result + "/";
          }
          return result;
        })
        .sort((a, b) => {
          return a.length - b.length;
        })
      : [];
  }
  return _sortedWorkspaceFolders;
}
Workspace.onDidChangeWorkspaceFolders(
  () => (_sortedWorkspaceFolders = undefined)
);

function getOuterMostWorkspaceFolder(folder: WorkspaceFolder): WorkspaceFolder {
  const sorted = sortedWorkspaceFolders();
  for (const element of sorted) {
    let uri = folder.uri.toString();
    if (uri.charAt(uri.length - 1) !== "/") {
      uri = uri + "/";
    }
    if (uri.startsWith(element)) {
      return Workspace.getWorkspaceFolder(Uri.parse(element).toString())!;
    }
  }
  return folder;
}

export async function activate(context: ExtensionContext): Promise<void> {
  context.logger.log('LEKE activate called');
  const module = context.asAbsolutePath(
    path.join("server", "lib", "server.js")
  );

  const config: WorkspaceConfiguration = Workspace.getConfiguration("cssPeek");
  const peekFromLanguages: Array<string> = config.get(
    "peekFromLanguages"
  ) as Array<string>;
  context.logger.log('LEKE peekFromLanguages', peekFromLanguages);
  const peekToInclude = SUPPORTED_EXTENSIONS.map((l) => `**/*.${l}`);
  const peekToExclude: Array<string> = config.get("peekToExclude") as Array<
    string
  >;

  function didOpenTextDocument(document: TextDocument): void {
    debugger;
    try {
      const uri: Uri = Uri.parse(document.uri);
      if (
        !["file", "untitled"].includes(uri.scheme) ||
        (!peekFromLanguages.includes(document.languageId) &&
          !SUPPORTED_EXTENSION_REGEX.test(path.basename(uri.toString())))
      ) {
        return;
      }

      const documentSelector = [
        ...SUPPORTED_EXTENSIONS.map((language) => ({
          scheme: "file",
          language,
        })),
        ...SUPPORTED_EXTENSIONS.map((language) => ({
          scheme: "untitled",
          language,
        })),
        ...peekFromLanguages.map((language) => ({
          scheme: "file",
          language,
        })),
        ...peekFromLanguages.map((language) => ({
          scheme: "untitled",
          language,
        })),
      ];

      // Untitled files go to a default client.
      if (uri.scheme === "untitled" && !defaultClient) {
        const debugOptions = {execArgv: ["--nolazy", "--inspect-brk=6045"]};
        const serverOptions = {
          run: {module, transport: TransportKind.ipc},
          debug: {
            module,
            transport: TransportKind.ipc,
            options: debugOptions,
          },
        };
        const clientOptions: LanguageClientOptions = {
          documentSelector,
          synchronize: {
            configurationSection: "cssPeek",
          },
          initializationOptions: {
            stylesheets: [],
            peekFromLanguages,
          },
          diagnosticCollectionName: "css-peek",
        };
        defaultClient = new LanguageClient(
          "css-peek",
          "css-peek",
          serverOptions,
          clientOptions
        );
        defaultClient.start();
        context.subscriptions.push(services.registLanguageClient(defaultClient));
        return;
      }
      let folder = Workspace.getWorkspaceFolder(uri.toString());
      // Files outside a folder can't be handled. This might depend on the language.
      // Single file languages like JSON might handle files outside the workspace folders.
      if (!folder) {
        return;
      }
      // If we have nested workspace folders we only start a server on the outer most workspace folder.
      folder = getOuterMostWorkspaceFolder(folder);

      if (!clients.has(folder.uri.toString())) {
        Workspace.findFiles(
          `{${(peekToInclude || []).join(",")}}`,
          `{${(peekToExclude || []).join(",")}}`
        ).then((file_searches) => {
          const potentialFiles: Uri[] = file_searches.filter(
            (uri: Uri) => uri.scheme === "file"
          );

          const debugOptions = {
            execArgv: ["--nolazy", `--inspect-brk=6046`],
          };
          const serverOptions = {
            run: {module, transport: TransportKind.ipc},
            debug: {
              module,
              transport: TransportKind.ipc,
              options: debugOptions,
            },
          };
          const clientOptions: LanguageClientOptions = {
            documentSelector,
            diagnosticCollectionName: "css-peek",
            synchronize: {
              configurationSection: "cssPeek",
            },
            initializationOptions: {
              stylesheets: potentialFiles.map((u) => ({
                uri: u.toString(),
                // TODO: don't rely on fsPath in a virtual workspace
                // https://github.com/microsoft/vscode/wiki/Virtual-Workspaces
                fsPath: u.fsPath,
              })),
              peekFromLanguages,
            },
          };
          const client = new LanguageClient(
            "css-peek",
            "css-peek",
            serverOptions,
            clientOptions
          );
          client.start();
          context.subscriptions.push(services.registLanguageClient(client));
          context.logger.log('LEKE register services');
          clients.set(folder.uri.toString(), client);
        });
      }
    } catch (e) {
      console.error(e);
    }
  }

  Workspace.onDidOpenTextDocument(didOpenTextDocument);
  Workspace.textDocuments.forEach(didOpenTextDocument);
  Workspace.onDidChangeWorkspaceFolders((event) => {
    for (const folder of event.removed) {
      const client = clients.get(folder.uri.toString());
      if (client) {
        clients.delete(folder.uri.toString());
        client.stop();
      }
    }
  });
}

export async function deactivate(): Promise<void> {
  const promises: Promise<void>[] = [];
  if (defaultClient) {
    promises.push(defaultClient.stop());
  }
  for (const client of clients.values()) {
    promises.push(client.stop());
  }
  return Promise.all(promises).then(() => undefined);
}

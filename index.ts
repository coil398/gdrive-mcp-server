#!/usr/bin/env node

import { authenticate } from "@google-cloud/local-auth";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import fs from "fs";
import { google } from "googleapis";
import path from "path";
import { fileURLToPath } from 'url';

const drive = google.drive("v3");

// --root-folder / GDRIVE_ROOT_FOLDER_ID でフォルダIDを直接指定する（優先）
function getDirectRootFolderId(): string | null {
  const argIndex = process.argv.indexOf("--root-folder");
  if (argIndex !== -1 && process.argv[argIndex + 1]) {
    return process.argv[argIndex + 1];
  }
  return process.env.GDRIVE_ROOT_FOLDER_ID ?? null;
}

// --root-folder-name / GDRIVE_ROOT_FOLDER_NAME でフォルダ名を指定する（IDが未指定の場合に使用）
function getRootFolderName(): string | null {
  const argIndex = process.argv.indexOf("--root-folder-name");
  if (argIndex !== -1 && process.argv[argIndex + 1]) {
    return process.argv[argIndex + 1];
  }
  return process.env.GDRIVE_ROOT_FOLDER_NAME ?? null;
}

// 起動時にフォルダ名→IDを解決して設定する（IDが直接指定されている場合はスキップ）
async function resolveRootFolderIdFromName(): Promise<void> {
  if (ROOT_FOLDER_ID) return;

  const folderName = getRootFolderName();
  if (!folderName) return;

  const escapedName = folderName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const res = await drive.files.list({
    q: `name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    pageSize: 1,
    fields: "files(id, name)",
  });

  const files = res.data.files ?? [];
  if (files.length === 0) {
    throw new Error(`フォルダ名 "${folderName}" のフォルダが Google Drive に見つかりませんでした。`);
  }

  ROOT_FOLDER_ID = files[0].id!;
  console.error(`Root folder resolved by name: "${folderName}" -> ${ROOT_FOLDER_ID}`);
}

let ROOT_FOLDER_ID: string | null = getDirectRootFolderId();

// 指定したファイル/フォルダ ID がルートフォルダ配下にあるかを再帰的に確認する
// depth は無限ループ防止のための上限
async function isWithinRootFolder(fileId: string, rootFolderId: string, depth = 0): Promise<boolean> {
  if (depth > 20) return false;
  if (fileId === rootFolderId) return true;

  const file = await drive.files.get({ fileId, fields: "parents" });
  const parents: string[] = file.data.parents ?? [];

  for (const parentId of parents) {
    if (parentId === rootFolderId) return true;
    if (await isWithinRootFolder(parentId, rootFolderId, depth + 1)) return true;
  }
  return false;
}

// ルートフォルダが設定されている場合に対象IDを検証し、範囲外なら例外を投げる
async function assertWithinRoot(fileId: string, label = "指定されたファイル/フォルダ"): Promise<void> {
  if (!ROOT_FOLDER_ID) return;
  const ok = await isWithinRootFolder(fileId, ROOT_FOLDER_ID);
  if (!ok) {
    throw new Error(
      `${label} (ID: ${fileId}) は許可されたルートフォルダ (ID: ${ROOT_FOLDER_ID}) の配下にありません。`
    );
  }
}

// create 系ツールで parent_id が省略された際のデフォルト親を返す
function defaultParentId(explicitParentId?: string): string[] | undefined {
  const parent = explicitParentId ?? ROOT_FOLDER_ID ?? undefined;
  return parent ? [parent] : undefined;
}

const server = new Server(
  {
    name: "example-servers/gdrive",
    version: "0.3.0",
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  },
);

server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
  const pageSize = 10;
  const params: any = {
    pageSize,
    fields: "nextPageToken, files(id, name, mimeType)",
  };

  if (request.params?.cursor) {
    params.pageToken = request.params.cursor;
  }

  const res = await drive.files.list(params);
  const files = res.data.files!;

  return {
    resources: files.map((file) => ({
      uri: `gdrive:///${file.id}`,
      mimeType: file.mimeType,
      name: file.name,
    })),
    nextCursor: res.data.nextPageToken,
  };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const fileId = request.params.uri.replace("gdrive:///", "");

  // First get file metadata to check mime type
  const file = await drive.files.get({
    fileId,
    fields: "mimeType",
  });

  // For Google Docs/Sheets/etc we need to export
  if (file.data.mimeType?.startsWith("application/vnd.google-apps")) {
    let exportMimeType: string;
    switch (file.data.mimeType) {
      case "application/vnd.google-apps.document":
        exportMimeType = "text/markdown";
        break;
      case "application/vnd.google-apps.spreadsheet":
        exportMimeType = "text/csv";
        break;
      case "application/vnd.google-apps.presentation":
        exportMimeType = "text/plain";
        break;
      case "application/vnd.google-apps.drawing":
        exportMimeType = "image/png";
        break;
      default:
        exportMimeType = "text/plain";
    }

    const res = await drive.files.export(
      { fileId, mimeType: exportMimeType },
      { responseType: "text" },
    );

    return {
      contents: [
        {
          uri: request.params.uri,
          mimeType: exportMimeType,
          text: res.data,
        },
      ],
    };
  }

  // For regular files download content
  const res = await drive.files.get(
    { fileId, alt: "media" },
    { responseType: "arraybuffer" },
  );
  const mimeType = file.data.mimeType || "application/octet-stream";
  if (mimeType.startsWith("text/") || mimeType === "application/json") {
    return {
      contents: [
        {
          uri: request.params.uri,
          mimeType: mimeType,
          text: Buffer.from(res.data as ArrayBuffer).toString("utf-8"),
        },
      ],
    };
  } else {
    return {
      contents: [
        {
          uri: request.params.uri,
          mimeType: mimeType,
          blob: Buffer.from(res.data as ArrayBuffer).toString("base64"),
        },
      ],
    };
  }
});

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const rootNote = ROOT_FOLDER_ID
    ? ` 操作はルートフォルダ (ID: ${ROOT_FOLDER_ID}) 配下に制限されています。`
    : "";
  return {
    tools: [
      {
        name: "search",
        description: "Search for files in Google Drive",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search query",
            },
          },
          required: ["query"],
        },
      },
      {
        name: "create_folder",
        description: `Create a new folder in Google Drive.${rootNote}`,
        inputSchema: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Name of the folder to create",
            },
            parent_id: {
              type: "string",
              description: ROOT_FOLDER_ID
                ? `ID of the parent folder (optional, defaults to root folder ID: ${ROOT_FOLDER_ID})`
                : "ID of the parent folder (optional, defaults to root)",
            },
          },
          required: ["name"],
        },
      },
      {
        name: "create_file",
        description: `Create a new text file in Google Drive with the given content.${rootNote}`,
        inputSchema: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Name of the file to create",
            },
            content: {
              type: "string",
              description: "Text content of the file",
            },
            mime_type: {
              type: "string",
              description: "MIME type of the file (e.g. text/plain, text/markdown). Defaults to text/plain.",
            },
            parent_id: {
              type: "string",
              description: ROOT_FOLDER_ID
                ? `ID of the parent folder (optional, defaults to root folder ID: ${ROOT_FOLDER_ID})`
                : "ID of the parent folder (optional, defaults to root)",
            },
          },
          required: ["name", "content"],
        },
      },
      {
        name: "upload_file",
        description: `Upload a file to Google Drive from base64-encoded content.${rootNote}`,
        inputSchema: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Name of the file to upload",
            },
            content_base64: {
              type: "string",
              description: "Base64-encoded file content",
            },
            mime_type: {
              type: "string",
              description: "MIME type of the file (e.g. image/png, application/pdf)",
            },
            parent_id: {
              type: "string",
              description: ROOT_FOLDER_ID
                ? `ID of the parent folder (optional, defaults to root folder ID: ${ROOT_FOLDER_ID})`
                : "ID of the parent folder (optional, defaults to root)",
            },
          },
          required: ["name", "content_base64", "mime_type"],
        },
      },
      {
        name: "move_file",
        description: `Move a file or folder to a different folder in Google Drive.${rootNote}`,
        inputSchema: {
          type: "object",
          properties: {
            file_id: {
              type: "string",
              description: "ID of the file or folder to move",
            },
            new_parent_id: {
              type: "string",
              description: "ID of the destination folder",
            },
          },
          required: ["file_id", "new_parent_id"],
        },
      },
      {
        name: "delete_file",
        description: `Delete a file or folder from Google Drive (moves to trash).${rootNote}`,
        inputSchema: {
          type: "object",
          properties: {
            file_id: {
              type: "string",
              description: "ID of the file or folder to delete",
            },
          },
          required: ["file_id"],
        },
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  switch (request.params.name) {
    case "search": {
      const userQuery = request.params.arguments?.query as string;
      const escapedQuery = userQuery.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      const formattedQuery = `fullText contains '${escapedQuery}'`;

      const res = await drive.files.list({
        q: formattedQuery,
        pageSize: 10,
        fields: "files(id, name, mimeType, modifiedTime, size)",
      });

      const fileList = res.data.files
        ?.map((file: any) => `${file.name} (${file.mimeType}) [id: ${file.id}]`)
        .join("\n");
      return {
        content: [
          {
            type: "text",
            text: `Found ${res.data.files?.length ?? 0} files:\n${fileList}`,
          },
        ],
        isError: false,
      };
    }

    case "create_folder": {
      const name = request.params.arguments?.name as string;
      const parentId = request.params.arguments?.parent_id as string | undefined;

      // 親フォルダが明示されている場合はルート配下か検証する
      if (parentId) {
        await assertWithinRoot(parentId, "指定された親フォルダ");
      }

      const parents = defaultParentId(parentId);
      const fileMetadata: any = {
        name,
        mimeType: "application/vnd.google-apps.folder",
      };
      if (parents) fileMetadata.parents = parents;

      const res = await drive.files.create({
        requestBody: fileMetadata,
        fields: "id, name, webViewLink",
      });

      return {
        content: [
          {
            type: "text",
            text: `Folder created successfully!\nName: ${res.data.name}\nID: ${res.data.id}\nLink: ${res.data.webViewLink}`,
          },
        ],
        isError: false,
      };
    }

    case "create_file": {
      const name = request.params.arguments?.name as string;
      const content = request.params.arguments?.content as string;
      const mimeType = (request.params.arguments?.mime_type as string) || "text/plain";
      const parentId = request.params.arguments?.parent_id as string | undefined;

      if (parentId) {
        await assertWithinRoot(parentId, "指定された親フォルダ");
      }

      const parents = defaultParentId(parentId);
      const fileMetadata: any = { name };
      if (parents) fileMetadata.parents = parents;

      const res = await drive.files.create({
        requestBody: fileMetadata,
        media: {
          mimeType,
          body: content,
        },
        fields: "id, name, webViewLink",
      });

      return {
        content: [
          {
            type: "text",
            text: `File created successfully!\nName: ${res.data.name}\nID: ${res.data.id}\nLink: ${res.data.webViewLink}`,
          },
        ],
        isError: false,
      };
    }

    case "upload_file": {
      const name = request.params.arguments?.name as string;
      const contentBase64 = request.params.arguments?.content_base64 as string;
      const mimeType = request.params.arguments?.mime_type as string;
      const parentId = request.params.arguments?.parent_id as string | undefined;

      if (parentId) {
        await assertWithinRoot(parentId, "指定された親フォルダ");
      }

      const buffer = Buffer.from(contentBase64, "base64");
      const parents = defaultParentId(parentId);
      const fileMetadata: any = { name };
      if (parents) fileMetadata.parents = parents;

      const { Readable } = await import("stream");
      const readable = Readable.from(buffer);

      const res = await drive.files.create({
        requestBody: fileMetadata,
        media: {
          mimeType,
          body: readable,
        },
        fields: "id, name, webViewLink",
      });

      return {
        content: [
          {
            type: "text",
            text: `File uploaded successfully!\nName: ${res.data.name}\nID: ${res.data.id}\nLink: ${res.data.webViewLink}`,
          },
        ],
        isError: false,
      };
    }

    case "move_file": {
      const fileId = request.params.arguments?.file_id as string;
      const newParentId = request.params.arguments?.new_parent_id as string;

      // 移動元ファイルと移動先フォルダの両方がルート配下か検証する
      await assertWithinRoot(fileId, "移動対象のファイル/フォルダ");
      await assertWithinRoot(newParentId, "移動先フォルダ");

      const currentFile = await drive.files.get({
        fileId,
        fields: "parents, name",
      });
      const currentParents = (currentFile.data.parents || []).join(",");

      const res = await drive.files.update({
        fileId,
        addParents: newParentId,
        removeParents: currentParents,
        fields: "id, name, parents",
      });

      return {
        content: [
          {
            type: "text",
            text: `File moved successfully!\nName: ${res.data.name}\nID: ${res.data.id}`,
          },
        ],
        isError: false,
      };
    }

    case "delete_file": {
      const fileId = request.params.arguments?.file_id as string;

      // 削除対象がルート配下か検証する
      await assertWithinRoot(fileId, "削除対象のファイル/フォルダ");

      const fileInfo = await drive.files.get({
        fileId,
        fields: "name",
      });
      const fileName = fileInfo.data.name;

      await drive.files.update({
        fileId,
        requestBody: { trashed: true },
      });

      return {
        content: [
          {
            type: "text",
            text: `File "${fileName}" (ID: ${fileId}) has been moved to trash.`,
          },
        ],
        isError: false,
      };
    }

    default:
      throw new Error("Tool not found");
  }
});

const credentialsPath = process.env.GDRIVE_CREDENTIALS_PATH || path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.gdrive-server-credentials.json",
);

async function authenticateAndSaveCredentials() {
  console.log("Launching auth flow…");
  const auth = await authenticate({
    keyfilePath: process.env.GDRIVE_OAUTH_PATH || path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../gcp-oauth.keys.json",
    ),
    scopes: ["https://www.googleapis.com/auth/drive"],
  });
  fs.writeFileSync(credentialsPath, JSON.stringify(auth.credentials));
  console.log("Credentials saved. You can now run the server.");
}

async function loadCredentialsAndRunServer() {
  if (!fs.existsSync(credentialsPath)) {
    console.error(
      "Credentials not found. Please run with 'auth' argument first.",
    );
    process.exit(1);
  }

  const credentials = JSON.parse(fs.readFileSync(credentialsPath, "utf-8"));
  const auth = new google.auth.OAuth2();
  auth.setCredentials(credentials);
  google.options({ auth });

  // フォルダ名が指定されている場合、Drive API でIDを解決する
  await resolveRootFolderIdFromName();

  if (ROOT_FOLDER_ID) {
    console.error(`Root folder restriction enabled: ${ROOT_FOLDER_ID}`);
  }
  console.error("Credentials loaded. Starting server.");
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// "auth" は argv[2] で判定。"--root-folder" が argv[2] に来ることはないので順序は問わない
if (process.argv[2] === "auth") {
  authenticateAndSaveCredentials().catch(console.error);
} else {
  loadCredentialsAndRunServer().catch(console.error);
}

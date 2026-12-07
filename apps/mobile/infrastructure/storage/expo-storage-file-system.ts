import { Directory, File, Paths } from "expo-file-system";

import type { StorageFileSystem } from "./local-storage-bootstrap";

function parts(path: string): [Directory, string[]] {
  const [root, ...rest] = path.split("/");
  if (rest.some((part) => part === "" || part === "." || part === ".."))
    throw new Error("Storage paths must stay inside an application directory");
  if (root === "document") return [Paths.document, rest];
  if (root === "cache") return [Paths.cache, rest];
  throw new Error("Unknown storage root");
}

function file(path: string): File {
  const [root, rest] = parts(path);
  return new File(root, ...rest);
}

function directory(path: string): Directory {
  const [root, rest] = parts(path);
  return new Directory(root, ...rest);
}

/** Adapts the application document and cache directories for the storage bootstrap. */
export const expoStorageFileSystem: StorageFileSystem = {
  delete(path) {
    const folder = directory(path);
    if (folder.exists) folder.delete();
    else {
      const entry = file(path);
      if (entry.exists) entry.delete();
    }
  },
  deleteDirectory(path) {
    const folder = directory(path);
    // Expo's `Directory.exists` returns false for inaccessible paths, so do not gate
    // directory deletion on `exists`; create idempotently and delete so access errors fail.
    folder.create({ idempotent: true, intermediates: true });
    folder.delete();
    if (folder.exists) throw new Error("Directory still exists after deletion");
  },
  exists(path) {
    return file(path).exists || directory(path).exists;
  },
  list(path) {
    const folder = directory(path);
    return folder.exists ? folder.list().map((entry) => entry.name) : [];
  },
  move(fromPath, toPath) {
    // `move` is asynchronous on Android; publishing must finish before the target is opened.
    file(fromPath).moveSync(file(toPath), { overwrite: false });
  },
  size(path) {
    return file(path).size;
  },
  touch(path) {
    file(path).create();
  },
  uri(path) {
    const folder = directory(path);
    return folder.exists ? folder.uri : file(path).uri;
  },
};

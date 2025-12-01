import { TFile } from 'obsidian';

/**
 * Определяет структуру файла для передачи через API
 */
export interface RemoteFile {
    path: string; // Путь к файлу в хранилище Obsidian
    content: string; // Содержимое файла
    lastModified: number; // Временная метка последнего изменения (Unix timestamp)
}

/**
 * Абстрактный класс для взаимодействия с сервером синхронизации
 */
export abstract class SyncAPIClient {
    protected apiUrl: string;
    protected apiKey: string;

    constructor(apiUrl: string, apiKey: string) {
        this.apiUrl = apiUrl;
        this.apiKey = apiKey;
    }

    // Метод для загрузки локального файла на сервер
    abstract uploadFile(file: RemoteFile): Promise<void>;

    // Метод для удаления файла на сервере
    abstract deleteFile(path: string): Promise<void>;

    // Метод для получения списка файлов и их временных меток с сервера
    abstract getRemoteFileList(): Promise<RemoteFile[]>;

    // Метод для скачивания содержимого конкретного файла с сервера
    abstract downloadFileContent(path: string): Promise<string>;
}

// TODO: Здесь вам нужно будет реализовать конкретный класс, 
// который использует fetch() или другую библиотеку для запросов к вашему API.
// Например, class MyCloudSyncClient extends SyncAPIClient { ... }

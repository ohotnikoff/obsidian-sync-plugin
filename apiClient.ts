import { App, Notice, TFile } from 'obsidian';

/**
 * Определяет структуру файла для передачи через API
 */
export interface RemoteFile {
    path: string; // Путь к файлу в хранилище Obsidian
    content: string; // Содержимое файла
    lastModified: number; // Временная метка последнего изменения (Unix timestamp)
    id?: string; // Добавляем ID файла Google Drive для отслеживания
}

/**
 * Абстрактный класс для взаимодействия с сервером синхронизации
 */
export abstract class SyncAPIClient {
    protected app: App; // Добавляем App в абстрактный класс
    protected apiUrl: string;

    constructor(app: App, apiUrl: string) {
        this.app = app;
        this.apiUrl = apiUrl;
    }

    // Абстрактный метод, который должен вернуть заголовки для запроса
    protected abstract getHeaders(): HeadersInit; 

    // Метод для загрузки локального файла на сервер
    abstract uploadFile(file: RemoteFile): Promise<void>;

    // Метод для удаления файла на сервере
    abstract deleteFile(path: string): Promise<void>;

    // Метод для получения списка файлов и их временных меток с сервера
    abstract getRemoteFileList(): Promise<RemoteFile[]>;

    // Метод для скачивания содержимого конкретного файла с сервера
    abstract downloadFileContent(path: string): Promise<string>;

    protected async getAccessToken(): Promise<string> {
        // ... (реализация будет в конкретном классе)
        return "";
    }
}

// TODO: Здесь вам нужно будет реализовать конкретный класс, 
// который использует fetch() или другую библиотеку для запросов к вашему API.
// Например, class MyCloudSyncClient extends SyncAPIClient { ... }


// Конкретная реализация для Google Drive
export class GoogleDriveClient extends SyncAPIClient {
    private clientId: string;
    private clientSecret: string;
    private accessToken: string | null = null;
    private tokenExpiryTime: number = 0;
    private rootFolderId: string | null = null; // ID папки "Obsidian Sync" на GDrive

    constructor(app: App, clientId: string, clientSecret: string, refreshToken: string) {
        // Google API URL по умолчанию
        super(app, 'https://www.googleapis.com/drive/v3');
        this.clientId = clientId;
        this.clientSecret = clientSecret;
        this.refreshToken = refreshToken;
    }

    protected async getAccessToken(): Promise<string> {
        // Если токен еще действителен, возвращаем его
        if (this.accessToken && Date.now() < this.tokenExpiryTime) {
            return this.accessToken;
        }
        console.log('this.refreshToken', this.refreshToken);

        // Иначе запрашиваем новый Access Token с помощью Refresh Token
        const response = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: this.clientId,
                client_secret: this.clientSecret,
                refresh_token: this.refreshToken,
                grant_type: 'refresh_token',
            }).toString(),
        });

        if (!response.ok) {
            new Notice('Ошибка аутентификации Google Drive API.');
            throw new Error('Failed to refresh access token');
        }

        const data = await response.json();
        this.accessToken = data.access_token;
        // Токен истекает через data.expires_in секунд
        this.tokenExpiryTime = Date.now() + data.expires_in * 1000 - 10000; // Минус 10 секунд на всякий случай
        return this.accessToken;
    }

    // ВАЖНО: Нужна функция для поиска или создания корневой папки "Obsidian Sync"
    private async getRootFolderId(): Promise<string> {
        if (this.rootFolderId) return this.rootFolderId;
        const accessToken = await this.getAccessToken();
        const folderName = 'ObsidianSyncVault'; // Имя вашей папки на GDrive

        // Поиск папки
        const searchUrl = `${this.apiUrl}/files?q=name='${folderName}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
        const searchResponse = await fetch(searchUrl, {
            headers: { 'Authorization': `Bearer ${accessToken}` }
        });
        const searchData = await searchResponse.json();

     	if (searchData.files.length > 0) {
            this.rootFolderId = searchData.files[0].id;
            return this.rootFolderId!;
        } else {
            // Создание папки, если не найдена
            const createResponse = await fetch(`${this.apiUrl}/files`, {
                method: 'POST',
                headers: { 
                    'Authorization': `Bearer ${accessToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    name: folderName,
                    mimeType: 'application/vnd.google-apps.folder'
                })
            });
            const createData = await createResponse.json();
            this.rootFolderId = createData.id;
            return this.rootFolderId!;
        }
	}

    /**
     * Получает список всех файлов в корневой папке ObsidianSync на GDrive
     */
    async getRemoteFileList(): Promise<RemoteFile[]> {
        const accessToken = await this.getAccessToken();
        const rootFolderId = await this.getRootFolderId();

        // Ищем все файлы внутри нашей папки, исключая папки Google Docs/Sheets и корзину
        const query = `'${rootFolderId}' in parents and trashed=false and mimeType != 'application/vnd.google-apps.folder'`;
        const url = `${this.apiUrl}/files?q=${encodeURIComponent(query)}&fields=files(id, name, modifiedTime, fullPath)`;
        
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${accessToken}` }
        });

        if (!response.ok) throw new Error('Failed to get remote file list');

        const data = await response.json();

        // Преобразуем формат Google API в наш формат RemoteFile
        return data.files.map((file: any) => ({
            id: file.id,
            path: file.name, // NOTE: Google API v3 не возвращает полный путь легко, мы используем только имя файла здесь, что упростит жизнь. 
            content: '', // Контент скачиваем отдельно
            lastModified: new Date(file.modifiedTime).getTime()
        }));

        // Примечание: Для корректной работы с подпапками (как в Obsidian)
        // потребуется более сложная логика построения дерева папок GDrive и поиска по нему. 
        // Текущая реализация работает только если все файлы лежат в 1 корневой папке GDrive.
   }

    /**
     * Скачивает содержимое конкретного файла с GDrive по его пути
     */
    async downloadFileContent(path: string): Promise<string> {
        const accessToken = await this.getAccessToken();
        
        // Сначала нужно найти ID файла по его пути/имени (упрощенно)
        // В реальной системе с подпапками это сложный поиск.
        // Пока предполагаем, что `path` это просто `fileName.md`
        const rootFolderId = await this.getRootFolderId();
        const fileName = path.split('/').pop();

        const searchQuery = `'${rootFolderId}' in parents and name='${fileName}' and trashed=false`;
        const searchUrl = `${this.apiUrl}/files?q=${encodeURIComponent(searchQuery)}&fields=files(id)`;
        const searchResponse = await fetch(searchUrl, { headers: { 'Authorization': `Bearer ${accessToken}` } });
        const searchData = await searchResponse.json();

        if (searchData.files.length === 0) throw new Error(`File not found on GDrive: ${path}`);
        const fileId = searchData.files[0].id;

        // Скачиваем содержимое файла (export=download)
        const downloadUrl = `${this.apiUrl}/files/${fileId}?alt=media`;
        const downloadResponse = await fetch(downloadUrl, {
            headers: { 'Authorization': `Bearer ${accessToken}` }
        });

        if (!downloadResponse.ok) throw new Error(`Failed to download file content for ID: ${fileId}`);

        return downloadResponse.text();
    }

    /**
     * Загружает или обновляет локальный файл на GDrive
     */
    async uploadFile(file: RemoteFile): Promise<void> {
        const accessToken = await this.getAccessToken();
        const rootFolderId = await this.getRootFolderId();
        const fileName = file.path.split('/').pop();

        // 1. Поиск существующего файла по имени в корневой папке
        const searchQuery = `'${rootFolderId}' in parents and name='${fileName}' and trashed=false`;
        const searchUrl = `${this.apiUrl}/files?q=${encodeURIComponent(searchQuery)}&fields=files(id, modifiedTime)`;
        const searchResponse = await fetch(searchUrl, { headers: { 'Authorization': `Bearer ${accessToken}` } });
        const searchData = await searchResponse.json();


        const boundary = 'foo_bar_baz';
        const CRLF = "\r\n";

        // --- Функция для создания тела multipart запроса ---
        const createMultipartBody = (metadata: any, content: string) => {
            const parts = [];
            
            // Часть 1: Метаданные (JSON)
            parts.push(`--${boundary}`);
            parts.push(`Content-Type: application/json; charset=UTF-8`);
            parts.push(CRLF); // Пустая строка перед контентом JSON
            parts.push(JSON.stringify(metadata));
            
            // Часть 2: Содержимое файла (Markdown)
            parts.push(`--${boundary}`);
            parts.push(`Content-Type: text/markdown`);
            parts.push(CRLF); // Пустая строка перед контентом MD
            parts.push(content);
            
            // Завершающая граница
            parts.push(`--${boundary}--`);

            // Объединяем все части с использованием CRLF как разделителя
            // Внимание: Здесь мы используем join(CRLF), чтобы добавить CRLF между строками массива,
            // но в некоторых местах выше мы уже добавили CRLF вручную, чтобы обеспечить 
            // правильные пустые строки (CRLFCRLF). Это может быть сложно.
            
            // Давайте вернемся к предыдущему строковому подходу, но проверим его на пробелы:

            // const metadataPart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`;
            // const filePart = `--${boundary}\r\nContent-Type: text/markdown\r\n\r\n${file.content}\r\n`;
            // // const endBoundary = `--${boundary}--\r\n`;

            // const formData = new FormData();
            // formData.append('metadata', metadataPart);
            // formData.append('content', filePart);
            // return formData;

            const encoder = new TextEncoder();
            
            let bodyParts: Uint8Array[] = [];

            // Часть 1: Метаданные (JSON)
            const metadataPart = 
                `--${boundary}\r\n` +
                `Content-Type: application/json; charset=UTF-8\r\n\r\n` + // Двойной CRLF
                `${JSON.stringify(metadata)}\r\n`; // CRLF после JSON

            bodyParts.push(encoder.encode(metadataPart));

            // Часть 2: Содержимое файла (Markdown)
            const contentPart = 
                `--${boundary}\r\n` +
                `Content-Type: text/markdown\r\n\r\n` + // Двойной CRLF
                `${content}\r\n`; // CRLF после контента
                
            bodyParts.push(encoder.encode(contentPart));

            // Завершающая граница
            const endBoundary = `--${boundary}--\r\n`;
            bodyParts.push(encoder.encode(endBoundary));
            
            // Объединяем все части в единый Blob/ArrayBuffer
            const finalBody = new Blob(bodyParts, { type: 'multipart/related; boundary=' + boundary });
            // --- Конец формирования тела запроса ---
            return finalBody

            const body = 
                `--${boundary}${CRLF}` +
                `Content-Type: application/json; charset=UTF-8${CRLF}` +
                `${CRLF}` +
                `${JSON.stringify(metadata)}${CRLF}` +
                `--${boundary}${CRLF}` +
                `Content-Type: text/markdown${CRLF}` +
                `${CRLF}` +
                `${file.content}${CRLF}` +
                `--${boundary}--${CRLF}`;
            
            return body;
        };
        // --- Конец функции ---


        if (searchData.files.length > 0) {
            // Файл существует, ОБНОВЛЯЕМ его
            const existingFileId = searchData.files[0].id;
            const existingModifiedTime = new Date(searchData.files[0].modifiedTime).getTime();

            // Простая проверка временных меток перед обновлением
            if (file.lastModified <= existingModifiedTime) {
                console.log(`Файл ${fileName} на сервере новее или такой же. Пропускаю загрузку.`);
                return;
            }

            const metadata = {
                name: fileName,
                modifiedTime: new Date(file.lastModified).toISOString()
            };

            // Multipart Upload для обновления контента и метаданных одновременно
            const body = createMultipartBody(metadata, file.content);
            console.log("DEBUG PAYLOAD:", body);

            const updateResponse = await fetch(`${this.apiUrl}/files/${existingFileId}?uploadType=multipart`, {
                method: 'PATCH', // Используем PATCH для обновления
                headers: { 
                    'Authorization': `Bearer ${accessToken}`,
                    // 'Content-Type': `multipart/related; boundary=${boundary}`
                },
                // body: new Blob([body], {type: `multipart/related; boundary=${boundary}`})
                body: body
            });

            if (!updateResponse.ok) {
                // Добавим больше отладочной информации, если снова будет ошибка
                const errorText = await updateResponse.text();
                console.error("Ошибка при PATCH запросе:", errorText);
                throw new Error(`Failed to update file: ${fileName}. Details: ${errorText}`);
            }
            new Notice(`Обновлен файл на GDrive: ${fileName}`);

        } else {

            // Файл не существует, СОЗДАЕМ его
            const metadata = {
                name: fileName,
                parents: [rootFolderId],
                mimeType: 'text/markdown',
                modifiedTime: new Date(file.lastModified).toISOString()
            };

            const body = createMultipartBody(metadata, file.content);
            console.log("DEBUG PAYLOAD:", body);

            const createResponse = await fetch(`${this.apiUrl}/files?uploadType=multipart`, { // !!! Добавляем ?uploadType=multipart !!!
                method: 'POST',
                headers: { 
                    'Authorization': `Bearer ${accessToken}`,
                    // 'Content-Type': `multipart/related; boundary=${boundary}`
                },
                // body: new Blob([body], {type: `multipart/related; boundary=${boundary}`})
                body: body
            });

            if (!createResponse.ok) {
                 const errorText = await createResponse.text();
                 console.error("Ошибка при POST multipart запросе:", errorText);
                 throw new Error(`Failed to create file: ${fileName}. Details: ${errorText}`);
            }
            new Notice(`Создан файл на GDrive: ${fileName}`);
        }
    }

    /**
     * Удаляет файл на GDrive
     */
    async deleteFile(path: string): Promise<void> {
        const accessToken = await this.getAccessToken();
        const rootFolderId = await this.getRootFolderId();
        const fileName = path.split('/').pop();

        // Сначала найти ID файла по имени
        const searchQuery = `'${rootFolderId}' in parents and name='${fileName}' and trashed=false`;
        const searchUrl = `${this.apiUrl}/files?q=${encodeURIComponent(searchQuery)}&fields=files(id)`;
        const searchResponse = await fetch(searchUrl, { headers: { 'Authorization': `Bearer ${accessToken}` } });
        const searchData = await searchResponse.json();

        if (searchData.files.length === 0) {
            console.log(`Файл для удаления не найден на GDrive: ${path}`);
            return;
        }
        
        const fileId = searchData.files[0].id;

        // Отправляем запрос на удаление (перемещение в корзину)
        const deleteResponse = await fetch(`${this.apiUrl}/files/${fileId}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${accessToken}` }
        });

        if (!deleteResponse.ok) throw new Error(`Failed to delete file ID: ${fileId}`);
        new Notice(`Удален файл на GDrive: ${fileName}`);
    }

    // TODO: Реализовать остальные абстрактные методы (uploadFile, deleteFile, getRemoteFileList, downloadFileContent) 
    // с использованием fetch() и accessToken. Это потребует детальной работы с Google Drive API v3.
    // Это довольно объемная работа, требующая множества запросов: поиск файлов по пути, создание папок, загрузка/скачивание контента и т.д.
}


export class YandexDiskClient extends SyncAPIClient {
    private appFolderName = 'Obsidian Sync Plugin'; // Название вашего приложения в Яндексе
    private rootFolderPath = 'app:/ObsidianSyncVault'; // Путь к папке в "Приложениях" на Диске
    private accessToken: string;

    // Для Яндекс.Диска нам достаточно только Access Token, 
    // но в реальности нужно реализовать Refresh Token logic, как в Google
    constructor(app: App, accessToken: string) {
        super(app, 'https://cloud-api.yandex.net/v1/disk/resources');
        this.accessToken = accessToken;
    }
    
    private getHeaders(): HeadersInit {
        return {
            'Authorization': `OAuth ${this.accessToken}`,
            'Accept': 'application/json'
        };
    }

    private async ensureRootFolderExists(): Promise<void> {
        // Проверяем существование папки
        const checkResponse = await fetch(`${this.apiUrl}?path=${encodeURIComponent(this.rootFolderPath)}`, {
            method: 'GET',
            headers: this.getHeaders()
        });

        if (checkResponse.ok) {
            console.log(`Папка ${this.rootFolderPath} уже существует.`);
            return; // Папка уже есть, выходим
        }

        console.log('checkResponse.status', checkResponse.status);
        if (checkResponse.status === 404) {
            // Папки нет, создаем ее
            const createResponse = await fetch(`${this.apiUrl}?path=${encodeURIComponent(this.rootFolderPath)}`, {
                method: 'PUT',
                headers: this.getHeaders()
            });
            if (createResponse.ok) {
                console.log(`Папка ${this.rootFolderPath} успешно создана.`);
                return;
            } else {
                throw new Error(`Не удалось создать корневую папку Яндекса: ${createResponse.statusText}`);
            }
        } else {
            throw new Error(`Ошибка при проверке корневой папки Яндекса: ${checkResponse.statusText}`);
        }
    }

    /**
     * Получает список всех файлов на Яндекс.Диске в нашей папке
     */
    async getRemoteFileList(): Promise<RemoteFile[]> {
        // Запрос списка ресурсов в папке (с рекурсивным получением подпапок)
        const url = `${this.apiUrl}?path=${encodeURIComponent(this.rootFolderPath)}&limit=10000&fields=_embedded.items.path,_embedded.items.modified,_embedded.items.name,_embedded.items.type&recursive=true`;
        const response = await fetch(url, {
            headers: this.getHeaders()
        });

        if (!response.ok) throw new Error('Failed to get remote file list from Yandex: ' + response.statusText);

        const data = await response.json();
        const files: RemoteFile[] = [];

        // Определяем базовый префикс, который нужно удалить из item.path
        // item.path выглядит как "disk:/Приложения/Obsidian Sync Plugin/ObsidianSyncVault/..."
        const basePrefixToRemove = `disk:/Приложения/${this.appFolderName}/ObsidianSyncVault/`;

        // Рекурсивная функция для обхода дерева папок Яндекс.Диска
        const processItems = (items: any[]) => {
            for (const item of items) {
                console.log(`Обработка элемента: ${item.type} - ${item.name}`); // Добавляем лог

                if (item.type === 'file' && item.name.endsWith('.md')) { // Фильтруем только MD файлы
                    // Заменяем полный префикс Яндекса на пустую строку
                    let obsidianPath = item.path.replace(basePrefixToRemove, '');

                    console.log(`Добавлен файл в remoteFiles: ${obsidianPath}`);
                    files.push({
                        path: obsidianPath,
                        content: '', 
                        lastModified: new Date(item.modified).getTime()
                    });
                } else if (item.type === 'dir' && item._embedded?.items) {
                    console.log(`Рекурсивно обрабатываем содержимое папки: ${item.name}`);
                    console.log('item._embedded.items', item._embedded.items);
                    processItems(item._embedded.items);
                }
            }
        };


        if (data._embedded?.items) {
            processItems(data._embedded.items);
        }

        return files;
    }

    /**
     * Скачивает содержимое конкретного файла с Яндекс.Диска
     */
    async downloadFileContent(path: string): Promise<string> {
        // fullPath теперь будет app:/ObsidianSyncVault/README.md
        const fullPath = `${this.rootFolderPath}/${path}`;
        // Сначала получаем URL для скачивания
        const response = await fetch(`${this.apiUrl}/download?path=${encodeURIComponent(fullPath)}`, {
            headers: this.getHeaders()
        });

        if (!response.ok) throw new Error('Failed to get download URL from Yandex: ' + response.statusText);

        const data = await response.json();
        const downloadUrl = data.href;

        // Затем скачиваем контент
        const contentResponse = await fetch(downloadUrl);
        if (!contentResponse.ok) throw new Error('Failed to download file content from Yandex');

        return contentResponse.text();
    }

    /**
     * Загружает или обновляет локальный файл на Яндекс.Диск
     */
    async uploadFile(file: RemoteFile): Promise<void> {
        const fullPath = `${this.rootFolderPath}/${file.path}`;

        // 1. Получаем URL для загрузки (Яндекс использует специальный URL для загрузки, не PUT напрямую)
        const uploadUrlResponse = await fetch(`${this.apiUrl}/upload?path=${encodeURIComponent(fullPath)}&overwrite=true`, {
            headers: this.getHeaders()
        });

        if (!uploadUrlResponse.ok) {
            // Если папки не существует, нужно ее создать
            if (uploadUrlResponse.status === 409) {
                await this.createFolders(file.path);
                // Повторяем запрос URL для загрузки после создания папок
                return this.uploadFile(file); 
            }
            throw new Error('Failed to get upload URL from Yandex: ' + uploadUrlResponse.statusText);
        }

        const uploadData = await uploadUrlResponse.json();
        const uploadUrl = uploadData.href;

        // 2. Загружаем контент файла по полученному URL
        const uploadResponse = await fetch(uploadUrl, {
            method: 'PUT', // Используем PUT для загрузки
            headers: {
                'Content-Type': 'text/markdown'
            },
            body: file.content
        });

        if (!uploadResponse.ok) throw new Error(`Failed to upload file to Yandex: ${file.path}`);
        new Notice(`Загружен файл на Яндекс.Диск: ${file.path}`);
        
        // Яндекс.Диск не позволяет легко установить modifiedTime через REST API при загрузке. 
        // Придется смириться с тем, что время изменения будет временем загрузки.
    }

    /**
     * Удаляет файл на Яндекс.Диске
     */
    async deleteFile(path: string): Promise<void> {
        const fullPath = `${this.rootFolderPath}/${path}`;
        const response = await fetch(`${this.apiUrl}?path=${encodeURIComponent(fullPath)}&permanently=true`, {
            method: 'DELETE',
            headers: this.getHeaders()
        });

        if (!response.ok) throw new Error(`Failed to delete file on Yandex: ${path}`);
        new Notice(`Удален файл на Яндекс.Диске: ${path}`);
    }

    // Вспомогательная функция для создания папок при загрузке
    private async createFolders(filePath: string): Promise<void> {
        const parts = filePath.split('/');
        parts.pop(); // Удаляем имя файла, оставляем только папки
        let currentPath = this.rootFolderPath;

        for (const part of parts) {
            currentPath += `/${part}`;
            // Яндекс API создания папки: PUT запрос на /resources
            const response = await fetch(`${this.apiUrl}?path=${encodeURIComponent(currentPath)}`, {
                method: 'PUT',
                headers: this.getHeaders()
            });
            // Игнорируем ошибки, если папка уже существует (статус 409 Conflict)
            if (!response.ok && response.status !== 409) {
                throw new Error(`Failed to create folder on Yandex: ${currentPath}`);
            }
        }
    }

}
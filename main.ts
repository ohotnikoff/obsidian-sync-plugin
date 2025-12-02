import { App, Editor, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting, TFile } from 'obsidian';
import { YandexDiskClient, GoogleDriveClient, SyncAPIClient, RemoteFile } from './apiClient'; 

interface SyncPluginSettings {
    syncMode: 'auto' | 'manual';
    activeProvider: 'google' | 'yandex';
    exclusionList: string;

    // Настройки Google
    googleClientId: string;
    googleClientSecret: string;
    googleRefreshToken: string;

    // Настройки Yandex
    yandexClientId: string;
    yandexClientSecret: string;
    yandexAccessToken: string; 
}

const DEFAULT_SETTINGS: SyncPluginSettings = {
    syncMode: 'manual', // По умолчанию ручной режим
    activeProvider: 'yandex',
    exclusionList: 'Личные заметки/, Приватное/', // Пример: папки "Личные заметки" и "Приватное" по умолчанию исключены
    googleClientId: '',
    googleClientSecret: '',
    googleRefreshToken: '',
    yandexClientId: '',
    yandexClientSecret: '',
    yandexAccessToken: '',
}

export default class SyncPlugin extends Plugin {
	settings: SyncPluginSettings;
	private apiClient: SyncAPIClient; // Добавляем свойство для клиента API

	async onload() {
		await this.loadSettings();

        // Инициализируем клиент API при загрузке плагина
        // В реальной реализации здесь будет ваш конкретный класс MyCloudSyncClient
        // this.apiClient = new MyCloudSyncClient(this.settings.apiUrl, this.settings.apiKey); 
        this.initializeApiClient(); 

        // Добавляем команду "Синхронизировать сейчас (Выгрузить)"
        this.addCommand({
            id: 'sync-plugin-upload',
            name: 'Синхронизировать: Выгрузить изменения',
            callback: () => this.uploadChanges(),
        });

        // Добавляем команду "Синхронизировать сейчас (Загрузить)"
        this.addCommand({
            id: 'sync-plugin-download',
            name: 'Синхронизировать: Загрузить изменения',
            callback: () => this.downloadChanges(),
        });

        // Добавляем кнопку в левую боковую панель
        this.addRibbonIcon('cloud', 'Синхронизировать Obsidian', () => {
            if (this.settings.syncMode === 'manual') {
                this.uploadChanges();
                new Notice('Запущена ручная синхронизация (Выгрузка)...');
            } else {
                new Notice('Плагин в режиме автосинхронизации.');
            }
        });

		// Добавляем вкладку настроек
		this.addSettingTab(new SyncSettingTab(this.app, this));
		this.setupAutoSyncListeners();
	}

    private async initializeApiClient() {
        if (this.settings.activeProvider === 'google') {
            if (this.settings.googleClientId && this.settings.googleClientSecret && this.settings.googleRefreshToken) {
                this.apiClient = new GoogleDriveClient(
                    this.app,
                    this.settings.googleClientId,
                    this.settings.googleClientSecret,
                    this.settings.googleRefreshToken
                );
                new Notice('Используется провайдер: Google Drive');
            } else {
                this.apiClient = undefined;
                new Notice('Google Drive API не настроен.');
            }
        } else if (this.settings.activeProvider === 'yandex') {
            if (this.settings.yandexAccessToken) {
                this.apiClient = new YandexDiskClient(
                    this.app,
                    this.settings.yandexAccessToken
                );
                new Notice('Создаем корневую папку в яндексе');
                await this.apiClient.ensureRootFolderExists(); // создаем корневую папку
                new Notice('Используется провайдер: Яндекс.Диск');
            } else {
                this.apiClient = undefined;
                new Notice('Яндекс.Диск API не настроен.');
            }
        }
    }

    private async uploadChanges() {
      	if (!this.apiClient) return new Notice("API Client не настроен. Проверьте настройки.");

		new Notice('Загрузка всех локальных изменений...');
		const localFiles = this.app.vault.getFiles();

        for (const file of localFiles) {
            await this.uploadFile(file); // Используем существующий метод
        }

        // Здесь будет код, который берет все измененные файлы 
        // и отправляет их на ваш удаленный сервер/API
        console.log('Выгрузка изменений...');
        // await ваш_API_клиент.upload(files);
        new Notice('Изменения успешно выгружены!');
    }

    // Вспомогательный метод для загрузки одного файла
    private async uploadFile(file: TFile) {
        if (!this.shouldSync(file.path)) {
            return; // Пропускаем загрузку, если файл исключен
        }

        const content = await this.app.vault.read(file);
        const remoteFile: RemoteFile = {
            path: file.path,
            content: content,
            lastModified: file.stat.mtime // Время изменения файла в системе
        };
        await this.apiClient.uploadFile(remoteFile);
    }

	// САМЫЙ ВАЖНЫЙ МЕТОД: Обработка загрузки и конфликтов
    private async downloadChanges() {
        if (!this.apiClient) return new Notice("API Client не настроен. Проверьте настройки.");

        new Notice('Проверка обновлений с сервера...');
        const remoteFiles = await this.apiClient.getRemoteFileList();
        const localFilesMap = new Map(this.app.vault.getFiles().map(f => [f.path, f]));

        console.log('remoteFiles', remoteFiles);
        for (const remoteFile of remoteFiles) {
            // !!! Добавляем проверку перед обработкой загрузки !!!
            if (!this.shouldSync(remoteFile.path)) {
                console.log(`Исключен из загрузки: ${remoteFile.path}`);
                continue; // Переходим к следующему файлу в цикле
            }

            const localFile = localFilesMap.get(remoteFile.path);

            if (!localFile) {
                // Случай 1: Файл существует на сервере, но отсутствует локально. Скачиваем его.
                await this.createNewLocalFile(remoteFile);
            } else if (remoteFile.lastModified > localFile.stat.mtime) {
                // Случай 2: Файл на сервере новее локального. Обновляем локальный.
                await this.updateLocalFile(localFile, remoteFile);
            } else if (remoteFile.lastModified < localFile.stat.mtime) {
                // Случай 3: Локальный файл новее серверного (конфликт или просто еще не загружен).
                console.log(`Конфликт/Локальный новее для ${remoteFile.path}. Локальный будет загружен позже.`);
                // Тут можно реализовать более сложную логику обработки конфликтов, 
                // но пока просто игнорируем, предполагая, что uploadChanges() покроет этот случай.
            }
            // Случай 4: Временные метки совпадают. Ничего не делаем.
        }

        new Notice('Изменения успешно загружены!');
    }

    // Вспомогательные методы для downloadChanges:
    private async createNewLocalFile(remoteFile: RemoteFile) {
        const content = await this.apiClient.downloadFileContent(remoteFile.path);

        // // !!! НОВАЯ ЛОГИКА: Сначала создаем родительские папки в Obsidian !!!
        // const dir = remoteFile.path.substring(0, remoteFile.path.lastIndexOf('/'));
        // if (dir && !this.app.vault.getAbstractFileByPath(dir)) {
        //     // Используем ensureFolderExists Obsidian API для надежности
        //     await this.app.vault.createFolder(dir);
        //     console.log(`Создана локальная папка: ${dir}`);
        // }

        // Создаем новые папки, если нужно
        const dir = remoteFile.path.substring(0, remoteFile.path.lastIndexOf('/'));
        if (dir && !this.app.vault.getAbstractFileByPath(dir)) {
            await this.app.vault.createFolder(dir);
        }
        await this.app.vault.create(remoteFile.path, content);
        new Notice(`Создан новый файл: ${remoteFile.path}`);
    }

    private async updateLocalFile(localFile: TFile, remoteFile: RemoteFile) {
        const content = await this.apiClient.downloadFileContent(remoteFile.path);
        // Используем modify вместо create, чтобы обновить содержимое существующего файла
        await this.app.vault.modify(localFile, content); 
        new Notice(`Обновлен файл: ${remoteFile.path}`);
    }

	private setupAutoSyncListeners() {
	    if (this.settings.syncMode !== 'auto') return;

	    // Отслеживаем изменение файла (когда пользователь закончил писать и файл сохранился)
	    this.registerEvent(
	        this.app.vault.on('modify', (file) => {
	            if (file instanceof TFile && this.shouldSync(file.path)) {
	                console.log(`Файл изменен, автосинхронизация: ${file.path}`);
	                this.uploadFile(file); // Функция для загрузки конкретного файла
	            }
	        })
	    );
	    
	    // Отслеживаем создание файла
	    this.registerEvent(
	        this.app.vault.on('create', (file) => {
	             if (file instanceof TFile && this.shouldSync(file.path)) {
	                 this.uploadFile(file);
	             }
	        })
	    );

	    // Отслеживаем удаление файла
	     this.registerEvent(
	        this.app.vault.on('delete', (file) => {
	             if (file instanceof TFile && this.shouldSync(file.path)) {
	                 this.deleteFileOnServer(file);
	             }
	        })
	    );
	}

    // Функция-помощник для проверки, нужно ли синхронизировать файл
    private shouldSync(filePath: string): boolean {
        // Разбиваем список исключений из настроек на массив путей
        const exclusions = this.settings.exclusionList
            .split('\n') // Разделяем по новой строке
            .map(s => s.trim()) // Убираем пробелы по краям
            .filter(s => s.length > 0); // Удаляем пустые строки

        for (const excludedPath of exclusions) {
            // Проверяем, начинается ли путь файла с исключенного пути
            if (filePath.startsWith(excludedPath)) {
                console.log(`Исключен из синхронизации: ${filePath} из-за правила "${excludedPath}"`);
                return false; 
            }
        }
        return true;
    }

	onunload() {

	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

}

// Отдельный класс для настроек
class SyncSettingTab extends PluginSettingTab {
    plugin: SyncPlugin;

    constructor(app: App, plugin: SyncPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const {containerEl} = this;
        containerEl.empty();
        containerEl.createEl('h2', {text: 'Настройки синхронизации'});
        
        new Setting(containerEl)
            .setName('Режим синхронизации')
            .setDesc('Выберите автоматическую или ручную синхронизацию.')
            .addDropdown(dropdown => dropdown
                .addOption('manual', 'Вручную (По кнопке)')
                .addOption('auto', 'Автоматически (В фоне)')
                .setValue(this.plugin.settings.syncMode)
                .onChange(async (value: 'auto' | 'manual') => {
                    this.plugin.settings.syncMode = value;
                    await this.plugin.saveData(this.plugin.settings);
                    // Перезапускаем слушатели при смене режима
                    this.plugin.setupAutoSyncListeners(); 
                }));

        // --- Выбор Провайдера ---
        new Setting(containerEl)
            .setName('Активный провайдер синхронизации')
            .addDropdown(dropdown => dropdown
                .addOption('google', 'Google Drive')
                .addOption('yandex', 'Яндекс.Диск')
                .setValue(this.plugin.settings.activeProvider)
                .onChange(async (value: 'google' | 'yandex') => {
                    this.plugin.settings.activeProvider = value;
                    await this.plugin.saveData(this.plugin.settings);
                    this.plugin.initializeApiClient();
                    this.display(); // Перерисовываем страницу настроек, чтобы показать нужные поля
                }));

        // --- Поля Google Drive (отображаются только если activeProvider === 'google') ---
        if (this.plugin.settings.activeProvider === 'google') {
            containerEl.createEl('h3', {text: 'Настройки Google Drive API'});

            new Setting(containerEl)
                .setName('Client ID')
                .addText(text => text
                    .setValue(this.plugin.settings.clientId)
                    .onChange(async (value) => {
                        this.plugin.settings.clientId = value;
                        await this.plugin.saveData(this.plugin.settings);
                    }));

            new Setting(containerEl)
                .setName('Client Secret')
                .addText(text => text
                    .setValue(this.plugin.settings.clientSecret)
                    .onChange(async (value) => {
                        this.plugin.settings.clientSecret = value;
                        await this.plugin.saveData(this.plugin.settings);
                    }));

    		containerEl.createEl('h3', {text: 'Авторизация Google Drive'});

            // Добавляем поле для кода авторизации и кнопку
            let authCode = '';
            // 1. Блок с кнопкой "Получить код" и описанием
            new Setting(containerEl)
                .setName('Шаг 1: Получение кода')
                .setDesc('Нажмите кнопку ниже, чтобы открыть окно браузера и получить код авторизации Google.')
                .addButton(button => button
                    .setButtonText('Получить код авторизации')
                    .setCta() // Делает кнопку синей/акцентной
                    .onClick(() => {
                        this.getOAuthCode();
                    }));

            // 2. Блок с полем ввода кода и кнопкой обмена
            new Setting(containerEl)
                .setName('Шаг 2: Обмен кода на токен')
                .setDesc('Скопируйте код из браузера в поле ввода и нажмите "Сохранить".')
                .addText(text => text
                    .setPlaceholder('Вставьте код сюда...')
                    .onChange(value => {
                        authCode = value.trim();
                    }))
                .addButton(button => button
                    .setButtonText('Сохранить и получить Refresh Token')
                    .onClick(() => {
                        if (authCode) {
                            this.exchangeCodeForToken(authCode);
                        } else {
                            new Notice('Пожалуйста, вставьте код авторизации.');
                        }
                    }));

            // 3. (Опционально) Поле для отображения текущего статуса токена (например, "Авторизован" или "Требуется авторизация")
            new Setting(containerEl)
                .setName('Статус авторизации')
                .setDesc(this.plugin.settings.refreshToken ? '✓ Авторизован (токен сохранен)' : '✗ Требуется авторизация')
                .setClass(this.plugin.settings.refreshToken ? 'setting-item-success' : 'setting-item-warning');
           
    		containerEl.createEl('h3', {text: 'Фильтрация синхронизации'});       
        }

        // --- Поля Яндекс.Диска (отображаются только если activeProvider === 'yandex') ---
        if (this.plugin.settings.activeProvider === 'yandex') {
            containerEl.createEl('h3', {text: 'Настройки Яндекс.Диска API'});            
        
            new Setting(containerEl)
                .setName('Client ID')
                .addText(text => text
                    .setValue(this.plugin.settings.yandexClientId)
                    .onChange(async (value) => {
                        this.plugin.settings.yandexClientId = value;
                        await this.plugin.saveData(this.plugin.settings);
                    }));

            new Setting(containerEl)
                .setName('Client Secret')
                .addText(text => text
                    .setValue(this.plugin.settings.yandexClientSecret)
                    .onChange(async (value) => {
                        this.plugin.settings.yandexClientSecret = value;
                        await this.plugin.saveData(this.plugin.settings);
                    }));

            let authCode = '';

            new Setting(containerEl)
                .setName('Шаг 1: Получение кода')
                .setDesc('Нажмите кнопку, чтобы получить код авторизации Яндекса в браузере.')
                .addButton(button => button
                    .setButtonText('Получить код авторизации')
                    .setCta()
                    .onClick(() => {
                        // Здесь нужно вызвать метод для получения кода Яндекса
                        this.getYandexOAuthCode(this.plugin.settings.yandexClientId); 
                        // new Notice('Сначала добавьте Client ID Яндекса в настройки плагина (позже)');
                    }));

            new Setting(containerEl)
                .setName('Шаг 2: Обмен кода на токен')
                .addText(text => text
                    .setPlaceholder('Вставьте код сюда...')
                    .onChange(value => {
                        authCode = value.trim();
                    }))
                .addButton(button => button
                    .setButtonText('Сохранить Access Token')
                    .onClick(() => {
                        if (authCode) {
                            // Здесь нужно вызвать метод обмена токена Яндекса
                            this.exchangeYandexCodeForToken(authCode, this.plugin.settings.yandexClientId, this.plugin.settings.yandexClientSecret);
                            // new Notice('Сначала добавьте Client ID/Secret Яндекса в настройки плагина (позже)');
                        } else {
                            new Notice('Пожалуйста, вставьте код авторизации.');
                        }
                    }));

            // new Setting(containerEl)
            //     .setName('OAuth Токен Яндекса')
            //     .setDesc('Получите токен на oauth.yandex.ru с доступом к Диску и вставьте сюда.')
            //     .addText(text => text
            //         .setPlaceholder('Токен...')
            //         .setValue(this.plugin.settings.yandexAccessToken)
            //         .onChange(async (value) => {
            //             this.plugin.settings.yandexAccessToken = value.trim();
            //             await this.plugin.saveData(this.plugin.settings);
            //             this.plugin.initializeApiClient(); // Реинициализируем клиент при смене токена
            //         }));
        }

        new Setting(containerEl)
            .setName('Список исключений')
            .setDesc('Введите пути к папкам или заметкам, которые НЕ будут синхронизированы. Каждый путь с новой строки.')
            .addTextArea(area => area
                .setValue(this.plugin.settings.exclusionList)
                .onChange(async (value) => {
                    this.plugin.settings.exclusionList = value;
                    await this.plugin.saveData(this.plugin.settings);
                })
            );     
    }

    // Метод для открытия окна браузера для аутентификации
    private getOAuthCode() {
        const clientId = this.plugin.settings.clientId;
        if (!clientId) {
            new Notice('Сначала введите Client ID.');
            return;
        }

        const redirectUri = 'urn:ietf:wg:oauth:2.0:oob'; // Специальный URI для ручного копирования
        const scope = 'https://www.googleapis.com/auth/drive'; // Доступ только к файлам, созданным приложением
        const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        authUrl.searchParams.set('client_id', clientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', scope);
        authUrl.searchParams.set('access_type', 'offline'); // ОЧЕНЬ ВАЖНО: запрашиваем Refresh Token

        // Открываем URL в системном браузере
        console.log(authUrl.toString());
        // window.open(authUrl.toString(), '_blank');
    }

    // Метод для обмена полученного кода на Refresh Token и Access Token
    private async exchangeCodeForToken(code: string) {
        const { clientId, clientSecret } = this.plugin.settings;
        if (!clientId || !clientSecret) {
            new Notice('Пожалуйста, введите Client ID и Client Secret.');
            return;
        }
		
		new Notice('Обмен кода на Refresh Token...');

        try {
            const response = await fetch('https://oauth2.googleapis.com/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    client_id: clientId,
                    client_secret: clientSecret,
                    code: code,
                    redirect_uri: 'urn:ietf:wg:oauth:2.0:oob',
                    grant_type: 'authorization_code',
                }).toString(),
            });

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(`API Error: ${errorData.error_description || response.statusText}`);
            }

            const data = await response.json();
            const refreshToken = data.refresh_token;
            console.log(data);
            console.log(refreshToken);

            if (!refreshToken) {
                throw new Error('Refresh Token не был получен. Убедитесь, что в настройках Google API включен access_type=offline.');
            }

            // Сохраняем полученный Refresh Token в настройках плагина
            this.plugin.settings.refreshToken = refreshToken;
            await this.plugin.saveData(this.plugin.settings);
            
            // Инициализируем клиент API в основном плагине с новым токеном
            this.plugin.initializeApiClient(); 

            new Notice('Авторизация Google Drive успешна! Refresh Token сохранен.');
        } catch (error) {
            new Notice(`Ошибка авторизации: ${error.message}`);
            console.error(error);
        }
    }


    // Метод для открытия окна браузера для аутентификации Яндекса
    private getYandexOAuthCode(clientId: string) {
        if (!clientId) {
            new Notice('Сначала введите Client ID Яндекса.');
            return;
        }
        
        // redirect_uri для OOB Яндекса
        const redirectUri = 'https://oauth.yandex.ru/verification_code'; 

        const authUrl = new URL('https://oauth.yandex.ru/authorize');
        authUrl.searchParams.set('client_id', clientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        // Яндекс использует access_type=offline по умолчанию, refresh token выдается всегда

        console.log(authUrl.toString());
        // window.open(authUrl.toString(), '_blank');
    }

    // Метод для обмена полученного кода на Access Token и Refresh Token
    private async exchangeYandexCodeForToken(code: string, clientId: string, clientSecret: string) {
        if (!clientId || !clientSecret) {
            new Notice('Пожалуйста, введите Client ID и Client Secret Яндекса.');
            return;
        }

        new Notice('Обмен кода на Access Token...');

        try {
            const response = await fetch('https://oauth.yandex.ru/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    client_id: clientId,
                    client_secret: clientSecret,
                    code: code,
                    grant_type: 'authorization_code',
                }).toString(),
            });

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(`API Error: ${errorData.error_description || response.statusText}`);
            }

            const data = await response.json();
            const accessToken = data.access_token;
            // Яндекс также выдает data.refresh_token, его тоже нужно сохранить!

            if (!accessToken) {
                throw new Error('Access Token не был получен.');
            }

            // Сохраняем полученный Access Token в настройках плагина
            // NOTE: Мы сохраняем Access Token, который имеет ограниченный срок действия (1 час).
            // В реальной системе нужно сохранять Refresh Token и обновлять Access Token автоматически.
            this.plugin.settings.yandexAccessToken = accessToken; 
            await this.plugin.saveData(this.plugin.settings);
            
            this.plugin.initializeApiClient(); 

            new Notice('Авторизация Яндекс.Диска успешна! Токен сохранен.');
        } catch (error) {
            new Notice(`Ошибка авторизации Яндекса: ${error.message}`);
            console.error(error);
        }
    }    
}

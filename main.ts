import { App, Editor, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting } from 'obsidian';
import { SyncAPIClient, RemoteFile } from './apiClient'; 

interface SyncPluginSettings {
    syncMode: 'auto' | 'manual';
    apiUrl: string;
    apiKey: string;
    exclusionList: string;
}

const DEFAULT_SETTINGS: SyncPluginSettings = {
    syncMode: 'manual', // По умолчанию ручной режим
    apiUrl: '',
    apiKey: '',
    exclusionList: 'Личные заметки/, Приватное/', // Пример: папки "Личные заметки" и "Приватное" по умолчанию исключены
}

export default class SyncPlugin extends Plugin {
	settings: SyncPluginSettings;
	private apiClient: SyncAPIClient; // Добавляем свойство для клиента API

	async onload() {
		await this.loadSettings();

        // Инициализируем клиент API при загрузке плагина
        // В реальной реализации здесь будет ваш конкретный класс MyCloudSyncClient
        // this.apiClient = new MyCloudSyncClient(this.settings.apiUrl, this.settings.apiKey); 

        // ... (Все команды, кнопки и слушатели событий, которые мы добавили ранее) ...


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

		new Setting(containerEl)
			.setName('API URL')
			.setDesc('Укажите конечную точку (endpoint) облачного сервиса.')
			.addText(text => text
				.setPlaceholder('https://api.example.com')
				.setValue(this.plugin.settings.apiUrl)
				.onChange(async (value) => {
					this.plugin.settings.apiUrl = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('API Key')
			.setDesc('Требуется для аутентификации в облачном сервисе')
			.addText(text => text
				.setPlaceholder('Введите ваш ключ доступа')
				.setValue(this.plugin.settings.apiKey)
				.onChange(async (value) => {
					this.plugin.settings.apiKey = value;
					await this.plugin.saveSettings();
				}));

		containerEl.createEl('h3', {text: 'Фильтрация синхронизации'});
        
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
}

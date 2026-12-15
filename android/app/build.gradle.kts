plugins {
    id("com.android.application")
}

android {
    namespace = "app.murekkep"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.murekkep"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.6-android.1"
    }

    // Arayüz masaüstüyle ortak: ../../web doğrudan assets köküne girer (index.html, app.js, features/, fonts/).
    // Android'e özgü köprü betiği src/main/assets/android-bridge.js.
    sourceSets["main"].assets.srcDirs("src/main/assets", "../../web")

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // İmza anahtarı henüz yok: deneme sürümü hata ayıklama anahtarıyla imzalanır.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
}

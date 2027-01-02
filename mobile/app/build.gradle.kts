plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.hanser.assistant"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.hanser.assistant"
        // minSdk 26 (Android 8.0) covers >98.5% active devices & native TYPE_APPLICATION_OVERLAY / KeyStore;
        // targetSdk 35 (Android 15) ensures Android 14/15/16+ installs cleanly with zero legacy-target block.
        minSdk = 26
        targetSdk = 35
        versionCode = 35
        versionName = "2.10.10-mobile"
    }

    flavorDimensions += "edition"
    productFlavors {
        // GitHub public distribution: zero copyrighted PMX/voice assets, built-in original 3D Starter Avatar, zero API keys
        create("publicClean") {
            dimension = "edition"
        }
        // Local personal build (src/privateFull/ is gitignored): full 5 PMX skins + personal seeded config
        create("privateFull") {
            dimension = "edition"
            versionNameSuffix = "-private"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            isDebuggable = true
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }

    androidResources {
        // Keep 3D PMX/VMD/GLB/audio assets uncompressed for zero-copy streaming & faster WebGL loading
        noCompress += listOf("pmx", "vmd", "glb", "moc3", "moc", "wav", "mp3", "ogg", "tga", "spa", "sph")
    }

    packaging {
        resources {
            excludes += setOf(
                "META-INF/INDEX.LIST",
                "META-INF/io.netty.versions.properties",
                "META-INF/DEPENDENCIES",
                "META-INF/LICENSE*",
                "META-INF/NOTICE*"
            )
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.2")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")

    // Networking: OkHttp (AI SSE streaming, WebSocket TTS, Cloud Voice Clone) + MessagePack (Fish Audio)
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.msgpack:msgpack-core:0.9.8")
    implementation("com.google.code.gson:gson:2.11.0")

    // Lightweight localhost-only embedded server (127.0.0.1) unifying Main App & Floating Pet WebViews
    implementation("io.ktor:ktor-server-core:2.3.12")
    implementation("io.ktor:ktor-server-cio:2.3.12")
    implementation("io.ktor:ktor-server-websockets:2.3.12")
}

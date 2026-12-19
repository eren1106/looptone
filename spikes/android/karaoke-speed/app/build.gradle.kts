import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.looptone.spike.karaoke"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.looptone.spike.karaoke"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "0.0.1"
        ndk { abiFilters += "arm64-v8a" }
    }

    // QNN's backends for Qualcomm's AI chips (HTP, DSP) need newer chips or quantized models;
    // only the GPU backend is tried here.
    packaging { jniLibs { excludes += listOf("**/libQnnHtp*.so", "**/libQnnDsp*.so") } }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin { compilerOptions { jvmTarget = JvmTarget.JVM_17 } }

dependencies {
    // The engine desktop karaoke runs the model with (there as onnxruntime-web), in its build with
    // Qualcomm's own engine (QNN), whose GPU backend runs on the graphics chip through OpenCL.
    // For WebGPU, use the plain build instead (onnxruntime-android:1.32.0).
    implementation("com.microsoft.onnxruntime:onnxruntime-android-qnn:1.29.0")
}

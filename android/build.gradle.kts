plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.compose.compiler) apply false
    alias(libs.plugins.kotlin.serialization) apply false
}

// Keep Gradle build outputs out of iCloud-synced Desktop folders so macOS
// FileProvider does not inject duplicate "* 2.class" conflict files mid-build.
val tmpBuildRoot = File(System.getProperty("java.io.tmpdir"), "droplan-android-build")
allprojects {
    layout.buildDirectory.set(File(tmpBuildRoot, name))
}

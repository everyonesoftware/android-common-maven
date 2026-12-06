const group = 'net.everyonesoftware.android';

export function metadata(module, version, transfer = {}) {
    const {pom, gradle} = transfer;
    const dependency = (id, pin, scope, namespace = group) => `<dependency>
      <groupId>${namespace}</groupId><artifactId>${id}</artifactId><version>${pin}</version><scope>${scope}</scope>
    </dependency>`;
    return {
        '.pom': `<?xml version="1.0" encoding="UTF-8"?>\n<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion><groupId>${group}</groupId><artifactId>${module}</artifactId><version>${version}</version>
  <dependencyManagement><dependencies>${dependency('compose-bom', '2025.11.01', 'import', 'androidx.compose')}</dependencies></dependencyManagement>
  <dependencies>${pom ? dependency('apk-transfer', pom.version, pom.scope ?? 'runtime', pom.group) : ''}</dependencies>
</project>`,
        '.module': JSON.stringify({formatVersion: '1.1', component: {group, module, version}, variants: [
            {name: 'releaseVariantReleaseApiPublication', attributes: {'org.gradle.usage': 'java-api'}},
            {name: 'releaseVariantReleaseRuntimePublication', attributes: {'org.gradle.usage': 'java-runtime'},
                dependencies: gradle ? [{group: gradle.group ?? group, module: 'apk-transfer', version: {requires: gradle.version}}] : []},
            {name: 'releaseVariantReleaseSourcePublication', attributes: {'org.gradle.usage': 'java-runtime', 'org.gradle.category': 'documentation'}},
        ]}),
    };
}

export const transferAt = version => ({pom: {version}, gradle: {version}});

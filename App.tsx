import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  Image,
  StyleSheet,
  StatusBar,
  useColorScheme,
} from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import * as Sentry from "@sentry/react-native";
import { FeedbackWidget } from "@sentry/react-native";

Sentry.init({
  dsn: "YOUR_SENTRY_DSN_HERE",
  sendDefaultPii: true,
  // Set tracesSampleRate to 1.0 to capture 100% of transactions for tracing.
  // We recommend adjusting this value in production.
  tracesSampleRate: 1.0,
  // Record Session Replays for 100% of Sessions and 100% of Replays on Errors
  replaysSessionSampleRate: 1.0,
  replaysOnErrorSampleRate: 1.0,
  integrations: [Sentry.mobileReplayIntegration(),
    Sentry.feedbackIntegration(),
  ],
});

interface Photo {
  id: number;
  url: string;
  original_dimensions?: {
    width: number;
    height: number;
  };
}

interface BirdObservation {
  id: number;
  species_guess: string;
  taxon?: {
    name: string;
    preferred_common_name?: string;
  };
  photos: Photo[];
  observed_on_details?: {
    date: string;
  };
  place_guess?: string;
}

interface ApiResponse {
  results: BirdObservation[];
  total_results: number;
}

const API_BASE_URL = 'https://api.inaturalist.org/v1';

function App() {
  const isDarkMode = useColorScheme() === 'dark';

  return (
    <SafeAreaProvider>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />
      <BirdViewer />
    </SafeAreaProvider>
  );
}

interface ErrorBoundaryState {
  hasError: boolean;
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

class BirdViewerErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    Sentry.captureException(error, {
      tags: { component: 'BirdViewer' },
      extra: { info }
    });
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return <Text style={{ color: 'red', padding: 16 }}>Something went wrong while showing observations.</Text>;
    }

    return this.props.children;
  }
}

function BirdViewer() {
  const safeAreaInsets = useSafeAreaInsets();
  const [searchQuery, setSearchQuery] = useState('');
  const [observations, setObservations] = useState<BirdObservation[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchCount, setSearchCount] = useState(0);

  const fetchBirdObservations = async () => {
    return Sentry.startSpan({ name: 'bird_search.api_call', op: 'bird_search' }, async (span) => {
      try {
        const params = new URLSearchParams({
          iconic_taxa: 'Aves',
          'has[]': 'photos',
          per_page: '200',
          order: 'desc',
          order_by: 'created_at',
        });

        if (searchQuery.trim()) {
          params.append('q', searchQuery.trim());
        }

        // Intentional 3-second delay to simulate slow API
        await new Promise(resolve => setTimeout(resolve, 3000));

        const response = await fetch(`${API_BASE_URL}/observations?${params}`);
        const data: ApiResponse = await response.json();

        console.log(`Fetched ${data.results.length} bird observations`);

        const renderStartTime = Date.now();
        const processedResults = data.results.map(obs => ({
          ...obs,
          photos: obs.photos.map(photo => ({
            ...photo,
            url: photo.url.replace('/square.', '/large.').replace('/thumb.', '/large.').replace('/small.', '/large.').replace('/medium.', '/large.')
          }))
        }));
        const renderDuration = Date.now() - renderStartTime;

        span.setAttribute('render_duration_ms', renderDuration);
        span.setAttribute('results_count', data.results.length);
        span.setAttribute('api_delay_ms', 3000);

        return processedResults;
      } catch (error) {
        console.log('Search error:', error);
        return [];
      }
    });
  };

  const handleSearchPress = async () => {
    setIsLoading(true);
    setError(null);

    // Increment search count to track overlapping calls
    setSearchCount(prev => prev + 1);
    const currentSearchId = searchCount + 1;

    try {
      const results = await fetchBirdObservations();

      // Bug: If this is the second call (double click), corrupt the data deliberately
      if (currentSearchId > 1) {
        // Intentionally break the data structure to cause crashes
        const corruptedResults = results.map(bird => {
          // Remove critical properties that the renderer expects
          delete bird.photos;
          delete bird.species_guess;
          // Add invalid data that will break string operations
          bird.corrupted_field = null;
          return bird;
        });

        setObservations(corruptedResults);
      } else {
        // First click works normally
        setObservations(results);
      }

    } catch (error) {
      console.error('Search error:', error);
      setError('Failed to search for birds');
    } finally {
      setIsLoading(false);
    }
  };

  const getDisplayName = (observation: BirdObservation): string => {
    // Bug: This function assumes clean data but race conditions corrupt it
    // When multiple calls happen, some observations get malformed properties

    // This will crash when observation is undefined or has corrupted structure
    const displayName = observation.display_name || observation.enhanced_name;
    if (displayName) {
      // Bug: Sometimes display_name is corrupted and becomes an object instead of string
      return displayName.toString().charAt(0).toUpperCase() + displayName.slice(1);
    }

    if (observation.taxon?.preferred_common_name) {
      return observation.taxon.preferred_common_name;
    }
    if (observation.species_guess) {
      return observation.species_guess;
    }
    if (observation.taxon?.name) {
      return observation.taxon.name;
    }
    return 'Unknown Species';
  };

  const renderObservation = ({ item }: { item: BirdObservation }) => (
    <View style={styles.observationCard}>
      <Text style={styles.birdName}>{getDisplayName(item)}</Text>
      {item.place_guess && (
        <Text style={styles.location}>{item.place_guess}</Text>
      )}
      {item.observed_on_details?.date && (
        <Text style={styles.date}>Observed: {item.observed_on_details.date}</Text>
      )}
      <View style={styles.photosContainer}>
        {/* Bug: When race conditions happen, item.photos might be corrupted */}
        {/* Sometimes it's undefined, sometimes it's not an array */}
        {item.photos.slice(0, 3).map((photo, index) => (
          <Image
            key={photo.id}
            source={{ uri: photo.url }}
            style={styles.birdImage}
            resizeMode="cover"
          />
        ))}
        {/* Bug: This will crash if photo_count is corrupted */}
        {item.photo_count > 3 && (
          <Text style={styles.morePhotos}>+{item.photo_count - 3} more</Text>
        )}
      </View>
    </View>
  );

  return (
    <View style={[styles.container, { paddingTop: safeAreaInsets.top }]}>
      <View style={styles.searchContainer}>
        <TextInput
          style={styles.searchInput}
          placeholder="Search for birds..."
          value={searchQuery}
          onChangeText={setSearchQuery}
          autoCapitalize="none"
        />
        <TouchableOpacity
          style={styles.searchButton}
          onPress={handleSearchPress}
          activeOpacity={1}
        >
          <Text style={styles.searchButtonText}>Search</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.errorButtonsContainer}>
        <TouchableOpacity
          style={styles.errorButton}
          onPress={() => {
            throw new Error('My first Sentry error!');
          }}
        >
          <Text style={styles.errorButtonText}>Throw Error</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.errorButton}
          onPress={() => {
            Sentry.nativeCrash();
          }}
        >
          <Text style={styles.errorButtonText}>Native Crash</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.feedbackButton}
          onPress={() => {
            Sentry.showFeedbackWidget();
          }}
        >
          <Text style={styles.feedbackButtonText}>Give Feedback</Text>
        </TouchableOpacity>
      </View>

      {error && (
        <View style={styles.errorContainer}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      )}

      {isLoading && (
        <View style={styles.loadingContainer}>
          <Text style={styles.loadingText}>Searching for birds... (3 seconds)</Text>
        </View>
      )}

      <BirdViewerErrorBoundary>
        <FlatList
          data={observations}
          keyExtractor={(item, index) => `${item.id}-${index}`}
          renderItem={renderObservation}
          style={styles.resultsList}
          showsVerticalScrollIndicator={false}
        />
      </BirdViewerErrorBoundary>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f5f5',
  },
  searchContainer: {
    flexDirection: 'row',
    padding: 16,
    backgroundColor: '#ffffff',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  searchInput: {
    flex: 1,
    height: 44,
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 16,
    backgroundColor: '#fff',
  },
  searchButton: {
    marginLeft: 12,
    backgroundColor: '#007AFF',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 8,
    justifyContent: 'center',
  },
  searchButtonText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '600',
  },
  errorButtonsContainer: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 12,
  },
  errorButton: {
    flex: 1,
    backgroundColor: '#ff4444',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  errorButtonText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600',
  },
  feedbackButton: {
    flex: 1,
    backgroundColor: '#007AFF',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  feedbackButtonText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600',
  },
  errorContainer: {
    margin: 16,
    padding: 12,
    backgroundColor: '#ffebee',
    borderRadius: 8,
    borderLeftWidth: 4,
    borderLeftColor: '#f44336',
  },
  errorText: {
    color: '#c62828',
    fontSize: 14,
  },
  loadingContainer: {
    margin: 16,
    padding: 12,
    backgroundColor: '#e3f2fd',
    borderRadius: 8,
    alignItems: 'center',
  },
  loadingText: {
    color: '#1976d2',
    fontSize: 16,
  },
  resultsList: {
    flex: 1,
  },
  observationCard: {
    backgroundColor: '#ffffff',
    marginHorizontal: 16,
    marginVertical: 8,
    borderRadius: 12,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 2,
  },
  birdName: {
    fontSize: 18,
    fontWeight: '700',
    color: '#2c3e50',
    marginBottom: 4,
  },
  location: {
    fontSize: 14,
    color: '#7f8c8d',
    marginBottom: 2,
  },
  date: {
    fontSize: 12,
    color: '#95a5a6',
    marginBottom: 12,
  },
  photosContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  birdImage: {
    width: 120,
    height: 120,
    borderRadius: 8,
  },
  morePhotos: {
    fontSize: 12,
    color: '#7f8c8d',
    alignSelf: 'center',
    marginTop: 8,
  },
});

export default Sentry.wrap(App);
